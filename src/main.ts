import * as THREE from 'three';
import { PILOTS } from './bots/pilots.ts';
import { baselineCaptain } from './bots/carrier.ts';
import { type Recording, SEASON } from './command/campaign.ts';
import { fromShip } from './sim/deck.ts';
import type { Team } from './sim/controller.ts';
import { battle, carrierOperations } from './sim/scenarios.ts';
import type { AircraftType } from './sim/specs.ts';
import { TICK, World, type WorldOptions } from './sim/world.ts';
import { Music, Sound } from './view/audio.ts';
import { BattleView } from './view/battleView.ts';
import { makeBackground } from './view/environment.ts';
import { shared } from './view/glsl.ts';
import { FleetShow } from './view/fleetShow.ts';
import { Hud } from './view/hud.ts';
import { HumanPilot } from './view/human.ts';
import { type Action, Joystick, JoystickSetup, findPad, padName } from './view/joystick.ts';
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
const sound = new Sound(), music = new Music();

const joystick = new Joystick();
const setup = new JoystickSetup($('joystick'), () => joystick.forget());
$('setup-stick').addEventListener('click', () => setup.show());
let stickHeld = new Set<Action>(), hat: number | null = null;

type View = 'chase' | 'cockpit' | 'orbit' | 'flyby' | 'island';
let world!: World, human: HumanPilot | null = null, focus = 0, playing = false, paused = false, speed = 1, showHud = true;
let viewMode: View = 'chase', lookBack = false, over = -1, carry = 0;
const orbit = { yaw: 0.6, pitch: 0.12, distance: 17 };
const flybyAt = new THREE.Vector3(), gaze = new THREE.Vector3();
/** Let the camera choose whom to watch on the flight deck. */
let directing = false, directAt = 0;
let deckView = 0;
let smoothForward = new THREE.Vector3(0, 0, -1);

let mode = 'skirmish', show: FleetShow | null = null;
const recordings = new Map<string, Recording>();
let battleName = '', skipTo = 0, opponent = 'scripted';
function begin(chosen: string, seed: number, type: AircraftType): void {
  const bot = { name: 'baseline', create: PILOTS.baseline };
  human = null;
  mode = chosen;
  show?.close();
  show = null;
  const sizes = { duel: [1, 0], squadron: [8, 0], strike: [8, 6], watch: [40, 20], fleet: [80, 40], skirmish: [12, 0], wildcats: [1, 0] } as Record<string, [number, number]>;
  const captains = { blue: baselineCaptain(), red: baselineCaptain() };
  let options: WorldOptions, player = 0;
  if (mode === 'launch' || mode === 'landing' || mode === 'deck') {
    const pilot = { name: 'circuits', create: PILOTS.circuits };
    options = carrierOperations(seed, pilot, type, mode === 'landing' ? 1 : mode === 'launch' ? 8 : 14, mode === 'landing' ? 'approach' : 'deck', { blue: baselineCaptain(true) });
  } else {
    const [fighters, bombers] = sizes[mode] ?? sizes.duel, ships = bombers > 0;
    const enemy = mode === 'watch' || mode === 'strike' ? 'zero' : 'wildcat';
    options = battle(seed, { blue: { pilot: bot, fighters, bombers, type: type === 'dauntless' ? 'wildcat' : type, ships }, red: { pilot: bot, fighters, bombers, type: enemy, ships } }, undefined, captains);
    if (mode === 'strike') player = fighters;
  }
  if (['duel', 'squadron', 'strike', 'launch', 'landing'].includes(mode)) {
    const pilot = (human = new HumanPilot(mode === 'landing'));
    options.entries[player] = { ...options.entries[player], pilot: 'human', create: () => pilot };
  }
  if (mode === 'fleet') show = new FleetShow($('fleet'), recordings.get(battleName) ?? seed);
  if (mode === 'command') show = new FleetShow($('fleet'), seed, opponent);
  world = show ? show.driver.world : new World(options);
  view.reset(world);
  focus = player;
  viewMode = human ? 'chase' : mode === 'deck' ? 'island' : 'orbit';
  directing = mode === 'deck' || !!show;
  playing = true;
  paused = false;
  speed = 1;
  over = -1;
  deckView = world.aircraft[player].deck >= 0 ? 1 : 0;
  carry = 0;
  shared.uTime.value = 0;
  smoothForward = new THREE.Vector3(0, 0, -1).applyQuaternion(view.pose(focus).rotation);
  if (world.aircraft[focus].deck >= 0) smoothForward.setY(0.02).normalize();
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
  show?.before();
  if (show?.waiting) return;
  view.beforeTick(world);
  world.step();
  if (speed <= 8) view.afterTick(world);
  if (speed <= 2) sound.events(world, camera.position);
  for (const e of world.events) {
    if (e.kind === 'destroyed') {
      const victim = world.aircraft[e.target], by = e.by >= 10000 ? 'ship gunfire' : e.by >= 0 ? label(e.by) : null;
      feed(by ? `${by} shot down ${label(e.target)}` : `${label(e.target)} ${e.cause}`, victim.team === 'red' ? 'blue' : 'red');
    } else if (e.kind === 'trap') feed(`${label(e.id)} caught cable ${e.wire}`, world.aircraft[e.id].team);
    else if (e.kind === 'cleared') feed(`Wreck of ${label(e.target)} pushed over the side`, world.aircraft[e.target].team);
    else if (e.kind === 'sunk') {
      const s = world.ships[e.target - 10000];
      feed(`${label(e.by)} sank a ${s.spec.name.toLowerCase()}`, s.team === 'red' ? 'blue' : 'red');
    }
  }
}

function placeCamera(dt: number): void {
  const pose = view.pose(focus), a = world.aircraft[focus], p = pose.position;
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(pose.rotation), up = new THREE.Vector3(0, 1, 0).applyQuaternion(pose.rotation);
  let zoom = 62;
  view.hiddenAircraft = -1;
  camera.up.set(0, 1, 0);
  const flying = human && a.status === 'alive' && a.pilot === 'human';
  if (viewMode === 'cockpit') {
    view.hiddenAircraft = focus;
    camera.position.copy(p).addScaledVector(up, 0.95).addScaledVector(forward, 0.1);
    camera.up.copy(up);
    camera.lookAt(camera.position.clone().add(forward.clone().multiplyScalar(lookBack ? -10 : 10).applyAxisAngle(up, hat === null ? 0 : -hat)));
  } else if (viewMode === 'chase') {
    const want = flying ? new THREE.Vector3(human!.aim.x, human!.aim.y, human!.aim.z) : forward;
    smoothForward.lerp(want, 1 - Math.exp(-dt * (flying ? 14 : 3))).normalize();
    const look = lookBack ? smoothForward.clone().negate() : smoothForward.clone();
    if (hat !== null) look.applyAxisAngle(new THREE.Vector3(0, 1, 0), -hat); // the hat looks around
    // Sit higher and closer on deck, clear of whoever is parked behind.
    const parked = a.deck >= 0 && !a.wire ? 1 : 0;
    deckView += (parked - deckView) * (dt ? 1 - Math.exp(-dt * 1.2) : 0);
    camera.position.copy(p).addScaledVector(look, -15 + deckView * 4).add(new THREE.Vector3(0, 3.4 + deckView * 2.2, 0));
    camera.lookAt(camera.position.clone().add(look));
  } else if (viewMode === 'island') {
    // From the walkway on the carrier's island, zooming in on distant aircraft.
    const ship = world.ships.filter((s) => s.spec.flightDeck).sort((m, n) => Math.hypot(m.position.x - p.x, m.position.z - p.z) - Math.hypot(n.position.x - p.x, n.position.z - p.z))[0];
    if (ship) {
      const at = fromShip(ship, { x: 10.2, y: ship.spec.flightDeck!.height + 12, z: 6 });
      camera.position.set(at.x, at.y, at.z);
      gaze.lerp(p, gaze.distanceTo(p) > 4000 ? 1 : 1 - Math.exp(-dt * 5));
      camera.lookAt(gaze);
      zoom = THREE.MathUtils.clamp(3300 / Math.max(camera.position.distanceTo(gaze), 50), 9, 62);
    }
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
  if (Math.abs(camera.fov - zoom) > 0.01) { camera.fov += (zoom - camera.fov) * (viewMode === 'island' && dt ? 1 - Math.exp(-dt * 3) : 1); camera.updateProjectionMatrix(); }
  camera.updateMatrixWorld();
}

function updateScore(): void {
  const alive = (t: Team) => world.aircraft.filter((a) => a.team === t && (a.status === 'alive' || a.status === 'hangar')).length;
  $('blue').textContent = `Blue ${alive('blue')}`;
  $('red').textContent = !show?.fog && world.aircraft.some((a) => a.team === 'red') ? `${alive('red')} Red` : '';
  const left = Math.max(0, Math.ceil(world.timeLimit - world.time));
  $('clock').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  const a = world.aircraft[focus], status = $('watching');
  if (world.result && over < 0) over = world.time;
  if (world.result) {
    const names = show ? { red: document.querySelector('[data-name=red]')!.textContent, blue: document.querySelector('[data-name=blue]')!.textContent } : { red: 'Red', blue: 'Blue' };
    const w = world.result.winner, mine = human ? w === 'blue' ? 'You win' : w === 'draw' ? 'A draw' : 'You lose' : w === 'draw' ? 'A draw' : `${names[w]} wins`;
    status.textContent = `${mode === 'deck' || mode === 'launch' || mode === 'landing' ? 'Time is up' : `${mine} (${world.result.reason})`}. Press Enter to go again, or Escape for the menu.${show?.savedAs ? ` Saved at ${show.savedAs}` : ''}`;
  } else if (paused) status.textContent = 'Paused. Press P to carry on.';
  else if (human && a.pilot === 'human' && (a.status === 'alive' || a.status === 'hangar'))
    status.textContent = document.pointerLockElement || human.source === 'stick' ? '' : 'Click to capture the mouse';
  else status.textContent = `Watching ${label(focus)}${speed === 0 ? ', clock stopped' : speed !== 1 ? `, ${speed}× speed` : ''}`;
}

/** Follow someone still flying, preferably someone in a fight. */
/** In a fleet battle, follow the action: dive bombers going down, dogfights, launches, or the strike on its way. */
function directFleet(): void {
  const worth = (a: (typeof world.aircraft)[number]): number => {
    if (show?.fog && a.team !== show.fog) return -2;
    if (a.status === 'falling') return a.id === focus ? 5 : 0;
    if (a.status !== 'alive') return -1;
    const mode = (a.controller as { intent?: { mode: string } }).intent?.mode ?? '';
    if (a.bombs > 0 && a.brakes) return 9;
    if (a.command.fire && a.rounds > 0) return 7;
    if (world.ships.some((s) => s.team !== a.team && s.health > 0 && Math.hypot(s.position.x - a.position.x, s.position.z - a.position.z) < 5000)) return 6;
    return { outbound: 4, attack: 4.5, rolling: 3.5, stopping: 3.6, groove: 2.5, forming: 2, search: 2.2, patrol: 1 }[mode] ?? 0;
  };
  const best = world.aircraft.reduce((m, a) => (worth(a) > worth(m) ? a : m), world.aircraft[focus]);
  if (worth(best) > worth(world.aircraft[focus]) + 0.9) { focus = best.id; pipeline.cut(); }
}

/** Watch whoever is doing the most interesting thing on or near the flight deck. */
function direct(): void {
  if (show) { directFleet(); return; }
  const worth = (a: (typeof world.aircraft)[number]) => {
    const mode = (a.controller as { intent?: { mode: string } }).intent?.mode, s = world.ships[0];
    const away = Math.hypot(a.position.x - s.position.x, a.position.z - s.position.z);
    if (a.wreck) return 9;
    if (a.status !== 'alive') return -1;
    return { stopping: 8, rolling: 6, groove: away < 900 ? 7 : 3 - away / 3000, waveoff: 5 - away / 400, climbing: 4.5 - away / 250, taxiing: 2, returning: 1 - away / 9000 }[mode ?? ''] ?? 0;
  };
  const best = world.aircraft.reduce((m, a) => (worth(a) > worth(m) ? a : m), world.aircraft[focus]);
  if (worth(best) > worth(world.aircraft[focus]) + 0.5) focus = best.id;
}

function pickFocus(step: number): void {
  const alive = world.aircraft.filter((a) => a.status === 'alive' && (!show?.fog || a.team === show.fog));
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
  pollJoystick(now / 1000);
  render(dt);
}
/** Read the joystick once a frame: axes go to the pilot, button presses to whatever they are assigned to. */
function pollJoystick(now: number): void {
  if (setup.open) { setup.frame(now); return; }
  if (!menu.hidden) {
    const pad = findPad(), text = pad ? `${padName(pad)} is ready.` : 'Joystick? Plug it in and press a button on it.';
    if ($('stick').textContent !== text) $('stick').textContent = text;
    return;
  }
  const stick = joystick.read();
  hat = stick?.hat ?? null;
  if (human) human.stick = stick;
  const held = stick?.held ?? new Set<Action>(), pressed = (a: Action) => held.has(a) && !stickHeld.has(a);
  if (pressed('drop')) human?.dropBomb();
  if (pressed('landing')) human?.toggleLanding();
  if (pressed('view')) changeView();
  if (pressed('fire') && world.result) start();
  if (held.has('behind') !== stickHeld.has('behind')) lookBack = held.has('behind');
  stickHeld = held;
}

function render(dt: number): void {
  const running = playing && !paused;
  if (skipTo && playing) {
    // Work through to the minute the link asks for, a slice at a time, so the page stays alive.
    const until = performance.now() + 30;
    while (world.time < skipTo && !world.result && performance.now() < until) { show?.before(); view.beforeTick(world); world.step(); }
    $('watching').textContent = `Fast-forwarding: minute ${Math.floor(world.time / 60)} of ${Math.floor(skipTo / 60)}`;
    if (world.time < skipTo && !world.result) { show?.draw(focus); return; }
    skipTo = 0;
    pickFocus(0);
  }
  if (running) {
    if (show && !world.result) speed = show.speed();
    carry += dt * speed;
    const started = performance.now();
    while (carry >= TICK) {
      if (show?.waiting) { carry = 0; break; }
      tick();
      carry -= TICK;
      if (performance.now() - started > (show ? 24 : 40)) carry = 0; // never let a slow machine spiral
    }
    if (directing && world.time > directAt) { directAt = world.time + (show ? Math.max(5, speed * 4) : 1); direct(); }
    if (world.time < directAt - 400) directAt = 0;
    const a = world.aircraft[focus];
    waited = a.status === 'alive' || a.status === 'hangar' ? 0 : waited + dt;
    if (waited > 4 && !world.result) { waited = 0; pickFocus(0); if (human) viewMode = 'orbit'; }
  }
  shared.uTime.value = world.time + carry;
  if (menu.hidden === false) orbit.yaw += dt * 0.04;
  const between = running ? carry / TICK : 1;
  view.interpolate(world, between);
  placeCamera(dt);
  view.update(world, between, running ? dt * speed : 0, view.pose(focus).position);
  pipeline.render(scene, camera);
  show?.draw(focus);
  hud.draw(world, camera, world.aircraft[focus], human, showHud && !!menu.hidden, show?.fog ?? null);
  sound.frame(world, focus, running && !!menu.hidden && speed <= 2);
  updateScore();
}

function changeView(): void {
  const flying = human && world.aircraft[focus].pilot === 'human' && world.aircraft[focus].status === 'alive';
  const carrier = world.ships.some((s) => s.spec.flightDeck && s.health > 0);
  const order: View[] = flying ? ['chase', 'cockpit'] : ['orbit', 'chase', 'cockpit', 'flyby', ...(carrier ? ['island' as const] : [])];
  viewMode = order[(order.indexOf(viewMode) + 1) % order.length];
  flybyAt.set(0, 0, 0);
  pipeline.cut();
}

function start(): void {
  const data = new FormData(form);
  battleName = '';
  skipTo = 0;
  opponent = String(data.get('opponent') ?? 'scripted');
  begin(String(data.get('mode')), Number(data.get('seed')) || 1, String(data.get('type')) as AircraftType);
  menu.hidden = true;
  $('score').hidden = false;
  history.replaceState(null, '', `?mode=${mode}&seed=${Number(data.get('seed')) || 1}&type=${data.get('type')}${mode === 'command' ? `&opponent=${opponent}` : ''}`);
  sound.start();
  // The browser may refuse pointer lock (for example right after Escape); a click on the scene retries.
  if (human) void Promise.resolve(canvas.requestPointerLock()).catch(() => {});
}
function showMenu(): void {
  history.replaceState(null, '', location.pathname);
  battleName = '';
  skipTo = 0;
  document.exitPointerLock();
  menu.hidden = false;
  $('score').hidden = true;
  $('watching').textContent = '';
  begin('skirmish', 3, 'wildcat');
}

interface Published { id: string; blue: string; red: string; seed: number; minutes: number; season: number }
/** Recorded battles published with the game, each with its own link: /?battle=<id>, optionally &t=<minute>. */
async function loadBattles(): Promise<Published[]> {
  const list = (await (await fetch(`${import.meta.env.BASE_URL}battles/index.json`)).json()) as Published[];
  for (const b of list) {
    const link = document.createElement('a'), length = document.createElement('span');
    link.href = `/?battle=${b.id}`;
    link.textContent = `${b.blue} (blue) against ${b.red} (red), battle ${b.seed}`;
    length.textContent = `${b.minutes} min`;
    link.append(length);
    $('battles').append(link);
  }
  return list;
}
const published = loadBattles().catch((error) => { console.error('No recorded battles:', error); return [] as Published[]; });

/** Open a battle by its link. Battles from an earlier season play in that season's frozen viewer. */
async function openBattle(id: string, minute: number): Promise<boolean> {
  const battle = (await published).find((b) => b.id === id);
  if (!battle) return false;
  if (battle.season !== SEASON) { location.replace(`/seasons/${battle.season}/index.html${location.search}`); return true; }
  recordings.set(id, (await (await fetch(`${import.meta.env.BASE_URL}battles/${id}.json`)).json()) as Recording);
  battleName = id;
  document.title = `${battle.blue} against ${battle.red}, battle ${battle.seed}`;
  begin('fleet', battle.seed, 'wildcat');
  menu.hidden = true;
  $('score').hidden = false;
  skipTo = minute * 60;
  return true;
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
  if (e.code === 'KeyU' && !e.metaKey && !e.ctrlKey && !e.repeat) music.toggle(); // works in the menu too
  if (!menu.hidden || e.metaKey || e.ctrlKey) return;
  human?.keys.add(e.code);
  if (e.code === 'Space') e.preventDefault();
  if (e.repeat) return;
  const flying = human && world.aircraft[focus].pilot === 'human' && world.aircraft[focus].status === 'alive';
  if (e.code === 'KeyV') changeView();
  else if (e.code === 'KeyC') lookBack = true;
  else if (e.code === 'KeyG') human?.dropBomb();
  else if (e.code === 'KeyL') human?.toggleLanding();
  else if (e.code === 'KeyP') paused = !paused;
  else if (e.code === 'KeyH') showHud = !showHud;
  else if (e.code === 'KeyM') { sound.toggle(); music.silence(sound.muted); }
  else if (e.code === 'BracketRight' && !flying) { directing = false; pickFocus(1); }
  else if (e.code === 'BracketLeft' && !flying) { directing = false; pickFocus(-1); }
  else if (/^Digit[0-5]$/.test(e.code) && !flying) {
    const n = Number(e.code[5]);
    if (show?.desk) show.desk.setSpeed([8, 1, 3, 8, 20, 30][n]);
    else if (show) { show.auto = n === 0; if (n) show.pace = [1, 3, 8, 20, 60][n - 1]; }
    else if (n) speed = [1, 2, 4, 8, 16][n - 1];
  } else if (e.code === 'KeyN') show?.toggleChart();
  else if (e.code === 'Enter' && world.result) { if (battleName) location.reload(); else start(); }
  else if (e.code === 'Escape') showMenu();
});
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  pipeline.resize();
});

// Links open straight into a battle: /?battle=42-opus-vs-sonnet&t=30, or /?mode=watch&seed=7
const wanted = params.get('battle')?.replace(/\.json$/, '');
if (wanted && (await openBattle(wanted, Number(params.get('t')) || 0))) { /* playing */ }
else if (params.get('mode')) {
  opponent = params.get('opponent') ?? 'scripted';
  begin(params.get('mode')!, Number(params.get('seed')) || 1, (params.get('type') as AircraftType) || 'wildcat');
  menu.hidden = true;
  $('score').hidden = false;
} else showMenu();
requestAnimationFrame(frame);

if (import.meta.env.DEV) {
  // Handles for automated checks and for poking around in the console.
  Object.assign(window, {
    mayday: {
      music,
      get world() { return world; }, get human() { return human; }, get focus() { return focus; }, orbit, camera, renderer,
      set focus(id: number) { focus = id; directing = false; }, set view(v: View) { viewMode = v; flybyAt.set(0, 0, 0); pipeline.cut(); }, set paused(p: boolean) { paused = p; },
      skip(seconds: number) { for (let i = 0; i < seconds / TICK; i++) tick(); },
      render(frames = 1) { for (let i = 0; i < frames; i++) render(0); },
    },
  });
}
