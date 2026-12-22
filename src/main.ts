import * as THREE from 'three';
import { PILOTS } from './bots/baseline.ts';
import type { Team } from './sim/controller.ts';
import { battle } from './sim/scenarios.ts';
import type { AircraftType } from './sim/specs.ts';
import { TICK, World } from './sim/world.ts';
import { Sound } from './view/audio.ts';
import { BattleView } from './view/battleView.ts';
import { makeBackground } from './view/environment.ts';
import { shared } from './view/glsl.ts';
import { Hud } from './view/hud.ts';
import { HumanPilot } from './view/human.ts';
import { Pipeline } from './view/pipeline.ts';
import { makeNoise, makeWaves } from './view/textures.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('scene'), menu = $('menu'), form = $<HTMLFormElement>('setup');
const params = new URLSearchParams(location.search);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
shared.uNoise.value = makeNoise(renderer);
shared.uWaves.value = makeWaves();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.8, 60000);
const view = new BattleView();
view.sun.copy(shared.uSun.value);
const background = makeBackground();
scene.add(background, view.group);
// Light the aircraft with the same sky the player sees.
{
  const sky = new THREE.Scene(), probe = makeBackground(), generator = new THREE.PMREMGenerator(renderer);
  sky.add(probe);
  scene.environment = generator.fromScene(sky, 0, 0.1, 100, { position: new THREE.Vector3(0, 1800, 0) }).texture;
  scene.environmentIntensity = 1.0;
}
const pipeline = new Pipeline(renderer);
const hud = new Hud($<HTMLCanvasElement>('hud'));
const sound = new Sound();

type View = 'chase' | 'cockpit' | 'orbit' | 'flyby';
let world!: World, human: HumanPilot | null = null, focus = 0, playing = false, paused = false, speed = 1, showHud = true;
let viewMode: View = 'chase', lookBack = false, over = -1, carry = 0;
const orbit = { yaw: 0.6, pitch: 0.12, distance: 17 };
const flybyAt = new THREE.Vector3();
let smoothForward = new THREE.Vector3(0, 0, -1);

function begin(mode: string, seed: number, type: AircraftType): void {
  const bot = { name: 'baseline', create: PILOTS.baseline };
  human = null;
  const sizes = { duel: [1, 0], squadron: [8, 0], strike: [8, 6], watch: [40, 20], fleet: [80, 40], skirmish: [12, 0], wildcats: [1, 0] } as Record<string, [number, number]>;
  const [fighters, bombers] = sizes[mode] ?? sizes.duel;
  const ships = bombers > 0;
  const options = battle(seed, { blue: { pilot: bot, fighters, bombers, type, ships }, red: { pilot: bot, fighters, bombers, type: mode === 'watch' || mode === 'strike' ? 'zero' : 'wildcat', ships } });
  const player = mode === 'strike' ? fighters : 0;
  if (['duel', 'squadron', 'strike'].includes(mode)) {
    const pilot = (human = new HumanPilot());
    options.entries[player] = { ...options.entries[player], pilot: 'human', create: () => pilot };
  }
  world = new World(options);
  view.reset(world);
  focus = player;
  viewMode = human ? 'chase' : 'orbit';
  playing = true;
  paused = false;
  speed = 1;
  over = -1;
  carry = 0;
  shared.uTime.value = 0;
  smoothForward = new THREE.Vector3(0, 0, -1).applyQuaternion(view.pose(focus).rotation);
  $('feed').replaceChildren();
  $('watching').textContent = '';
  pipeline.cut();
}

function feed(text: string, team: Team): void {
  const li = document.createElement('li');
  li.textContent = text;
  li.style.color = team === 'red' ? '#ff6a4d' : '#58b4ff';
  $('feed').append(li);
  while ($('feed').children.length > 6) $('feed').firstChild!.remove();
  setTimeout(() => li.remove(), 9000);
}
const label = (id: number) => { const a = world.aircraft[id]; return a.pilot === 'human' ? 'You' : `${a.team === 'red' ? 'Red' : 'Blue'} ${a.spec.name} ${id + 1}`; };

function tick(): void {
  view.beforeTick(world);
  world.step();
  view.afterTick(world);
  if (speed <= 2) sound.events(world, camera.position);
  for (const e of world.events) {
    if (e.kind === 'destroyed') {
      const victim = world.aircraft[e.target], by = e.by >= 10000 ? 'ship gunfire' : e.by >= 0 ? label(e.by) : null;
      feed(by ? `${by} shot down ${label(e.target)}` : `${label(e.target)} ${e.cause}`, victim.team === 'red' ? 'blue' : 'red');
    } else if (e.kind === 'sunk') {
      const s = world.ships[e.target - 10000];
      feed(`${label(e.by)} sank a ${s.spec.name.toLowerCase()}`, s.team === 'red' ? 'blue' : 'red');
    }
  }
}

function placeCamera(dt: number): void {
  const pose = view.pose(focus), a = world.aircraft[focus], p = pose.position;
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(pose.rotation), up = new THREE.Vector3(0, 1, 0).applyQuaternion(pose.rotation);
  view.hiddenAircraft = -1;
  camera.up.set(0, 1, 0);
  const flying = human && a.status === 'alive' && a.pilot === 'human';
  if (viewMode === 'cockpit') {
    view.hiddenAircraft = focus;
    camera.position.copy(p).addScaledVector(up, 0.95).addScaledVector(forward, 0.1);
    camera.up.copy(up);
    camera.lookAt(camera.position.clone().addScaledVector(forward, lookBack ? -10 : 10));
  } else if (viewMode === 'chase') {
    const want = flying ? new THREE.Vector3(human!.aim.x, human!.aim.y, human!.aim.z) : forward;
    smoothForward.lerp(want, 1 - Math.exp(-dt * (flying ? 14 : 3))).normalize();
    const look = lookBack ? smoothForward.clone().negate() : smoothForward;
    camera.position.copy(p).addScaledVector(look, -15).add(new THREE.Vector3(0, 3.4, 0));
    camera.lookAt(camera.position.clone().add(look));
  } else if (viewMode === 'flyby') {
    const velocity = new THREE.Vector3(a.velocity.x, a.velocity.y, a.velocity.z);
    if (flybyAt.distanceTo(p) > 420 || flybyAt.lengthSq() === 0) {
      flybyAt.copy(p).addScaledVector(velocity, 2.4).add(new THREE.Vector3(14, 6, 14));
      flybyAt.y = Math.max(flybyAt.y, 8);
      pipeline.cut();
    }
    camera.position.copy(flybyAt);
    camera.lookAt(p);
  } else {
    const c = Math.cos(orbit.pitch);
    camera.position.copy(p).add(new THREE.Vector3(Math.sin(orbit.yaw) * c, Math.sin(orbit.pitch), Math.cos(orbit.yaw) * c).multiplyScalar(orbit.distance));
    camera.lookAt(p);
  }
  camera.position.y = Math.max(camera.position.y, 2);
  camera.updateMatrixWorld();
}

function updateScore(): void {
  const alive = (t: Team) => world.aircraft.filter((a) => a.team === t && a.status === 'alive').length;
  $('blue').textContent = `Blue ${alive('blue')}`;
  $('red').textContent = `${alive('red')} Red`;
  const left = Math.max(0, Math.ceil(world.timeLimit - world.time));
  $('clock').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  const a = world.aircraft[focus], status = $('watching');
  if (world.result && over < 0) over = world.time;
  if (world.result) {
    const w = world.result.winner, mine = human ? w === 'blue' ? 'You win' : w === 'draw' ? 'A draw' : 'You lose' : w === 'draw' ? 'A draw' : `${w === 'red' ? 'Red' : 'Blue'} wins`;
    status.textContent = `${mine} (${world.result.reason}). Press Enter to go again, or Escape for the menu.`;
  } else if (paused) status.textContent = 'Paused. Press P to carry on.';
  else if (human && a.pilot === 'human' && a.status === 'alive')
    status.textContent = document.pointerLockElement ? '' : 'Click to capture the mouse';
  else status.textContent = `Watching ${label(focus)}${speed !== 1 ? `, ${speed}× speed` : ''}`;
}

/** Follow someone still flying, preferably someone in a fight. */
function pickFocus(step: number): void {
  const alive = world.aircraft.filter((a) => a.status === 'alive');
  if (!alive.length) return;
  if (step) {
    const i = alive.findIndex((a) => a.id === focus);
    focus = alive[(i + step + alive.length) % alive.length].id;
  } else {
    const firing = alive.filter((a) => a.command.fire && a.rounds > 0);
    focus = (firing[0] ?? alive[0]).id;
  }
  flybyAt.set(0, 0, 0);
  pipeline.cut();
}

let last = performance.now(), waited = 0;
function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  render(dt);
}
function render(dt: number): void {
  const running = playing && !paused;
  if (running) {
    carry += dt * speed;
    const started = performance.now();
    while (carry >= TICK) {
      tick();
      carry -= TICK;
      if (performance.now() - started > 40) carry = 0; // never let a slow machine spiral
    }
    const a = world.aircraft[focus];
    waited = a.status === 'alive' ? 0 : waited + dt;
    if (waited > 4 && !world.result) { waited = 0; pickFocus(0); if (human) viewMode = 'orbit'; }
  }
  shared.uTime.value = world.time + carry;
  if (menu.hidden === false) orbit.yaw += dt * 0.04;
  placeCamera(dt);
  view.update(world, running ? carry / TICK : 1, running ? dt * speed : 0, view.pose(focus).position);
  pipeline.render(scene, camera);
  hud.draw(world, camera, world.aircraft[focus], human, showHud && !!menu.hidden);
  sound.frame(world, focus, running && !!menu.hidden && speed <= 2);
  updateScore();
}

function start(): void {
  const data = new FormData(form);
  begin(String(data.get('mode')), Number(data.get('seed')) || 1, String(data.get('type')) as AircraftType);
  menu.hidden = true;
  $('score').hidden = false;
  sound.start();
  // The browser may refuse pointer lock (for example right after Escape); a click on the scene retries.
  if (human) void Promise.resolve(canvas.requestPointerLock()).catch(() => {});
}
function showMenu(): void {
  document.exitPointerLock();
  menu.hidden = false;
  $('score').hidden = true;
  $('watching').textContent = '';
  begin('skirmish', 3, 'wildcat');
}

form.addEventListener('submit', (e) => { e.preventDefault(); start(); });
canvas.addEventListener('mousedown', (e) => {
  // Capturing the mouse can be refused, so flying also works without it.
  if (human && !document.pointerLockElement) void Promise.resolve(canvas.requestPointerLock()).catch(() => {});
  if (human && e.button === 0) human.fire = true;
});
addEventListener('mouseup', () => { if (human) human.fire = false; });
addEventListener('mousemove', (e) => {
  if (!menu.hidden) return;
  if (human && world.aircraft[focus].pilot === 'human' && world.aircraft[focus].status === 'alive') human.look(e.movementX, e.movementY);
  else if (e.buttons & 1) {
    orbit.yaw -= e.movementX * 0.005;
    orbit.pitch = THREE.MathUtils.clamp(orbit.pitch + e.movementY * 0.004, -1.3, 1.3);
    viewMode = 'orbit';
  }
});
addEventListener('wheel', (e) => { orbit.distance = THREE.MathUtils.clamp(orbit.distance * Math.exp(e.deltaY * 0.001), 9, 1500); }, { passive: true });
addEventListener('blur', () => { human?.keys.clear(); if (human) human.fire = false; });
addEventListener('keyup', (e) => { human?.keys.delete(e.code); if (e.code === 'KeyC') lookBack = false; });
addEventListener('keydown', (e) => {
  if (!menu.hidden || e.metaKey || e.ctrlKey) return;
  human?.keys.add(e.code);
  if (e.code === 'Space') e.preventDefault();
  if (e.repeat) return;
  const flying = human && world.aircraft[focus].pilot === 'human' && world.aircraft[focus].status === 'alive';
  if (e.code === 'KeyV') {
    const order: View[] = flying ? ['chase', 'cockpit'] : ['orbit', 'chase', 'cockpit', 'flyby'];
    viewMode = order[(order.indexOf(viewMode) + 1) % order.length];
    flybyAt.set(0, 0, 0);
    pipeline.cut();
  } else if (e.code === 'KeyC') lookBack = true;
  else if (e.code === 'KeyG') human?.dropBomb();
  else if (e.code === 'KeyP') paused = !paused;
  else if (e.code === 'KeyH') showHud = !showHud;
  else if (e.code === 'KeyM') sound.toggle();
  else if (e.code === 'BracketRight' && !flying) pickFocus(1);
  else if (e.code === 'BracketLeft' && !flying) pickFocus(-1);
  else if (/^Digit[1-4]$/.test(e.code) && !flying) speed = [1, 2, 4, 8][Number(e.code[5]) - 1];
  else if (e.code === 'Enter' && world.result) start();
  else if (e.code === 'Escape') showMenu();
});
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  pipeline.resize();
});

// A link can open straight into a battle: ?mode=watch&seed=7
if (params.get('mode')) {
  begin(params.get('mode')!, Number(params.get('seed')) || 1, (params.get('type') as AircraftType) || 'wildcat');
  menu.hidden = true;
  $('score').hidden = false;
} else showMenu();
requestAnimationFrame(frame);

if (import.meta.env.DEV) {
  // Handles for automated checks and for poking around in the console.
  Object.assign(window, {
    mayday: {
      get world() { return world; }, orbit, camera, renderer,
      set focus(id: number) { focus = id; }, set view(v: View) { viewMode = v; flybyAt.set(0, 0, 0); pipeline.cut(); }, set paused(p: boolean) { paused = p; },
      skip(seconds: number) { for (let i = 0; i < seconds / TICK; i++) tick(); },
      render(frames = 1) { for (let i = 0; i < frames; i++) render(0); },
    },
  });
}
