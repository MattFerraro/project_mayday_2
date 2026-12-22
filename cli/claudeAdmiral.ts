import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admiralBriefing, admiralQuestion, journalEntry, parseDecision } from '../src/command/briefing.ts';
import type { Briefing, Setup } from '../src/command/campaign.ts';
import { type Admiral, type Decision, type Report, checkDecision } from '../src/command/orders.ts';

export interface Usage { calls: number; failures: number; seconds: number; outputTokens: number; listPriceUsd: number }
const EMPTY = mkdtempSync(join(tmpdir(), 'mayday-admiral-'));

/** An admiral played by a Claude model through the `claude` command, so it uses the signed-in membership. No tools, no files, no memory beyond its own log. */
export class ClaudeAdmiral implements Admiral {
  readonly name: string;
  readonly usage: Usage = { calls: 0, failures: 0, seconds: 0, outputTokens: 0, listPriceUsd: 0 };
  private readonly model: string;
  private readonly system: string;
  private readonly most: number;
  private readonly journal: string[] = [];
  private last: { minutes: number; decision: Decision } | null = null;

  /** `most`: calls allowed per battle. After that the admiral falls silent and standing operations run their course. */
  constructor(model: string, briefing: Briefing, setup: Setup, most = 100) { this.name = this.model = model; this.system = admiralBriefing(briefing, setup, most); this.most = most; }

  async decide(report: Report): Promise<Decision> {
    if (this.last) {
      const said = report.news.filter((n) => n.startsWith('Staff: ')).map((n) => n.slice(7));
      this.journal.push(journalEntry(this.last.minutes, this.last.decision, said));
      this.last = null;
    }
    if (this.usage.calls >= this.most) return { orders: [], wake_minutes: 20 };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { decision } = checkDecision(await this.ask(admiralQuestion(report, this.journal)));
        this.last = { minutes: report.minutes, decision };
        return decision;
      } catch (error) { this.usage.failures++; console.error(`${this.name}: ${(error as Error).message}`); }
    }
    return { orders: [], wake_minutes: 3, note: '(no usable reply)' };
  }

  private async ask(question: string): Promise<unknown> {
    this.usage.calls++;
    const { answer, seconds, outputTokens, usd } = await askClaude(this.model, this.system, question);
    this.usage.seconds += seconds;
    this.usage.outputTokens += outputTokens;
    this.usage.listPriceUsd += usd;
    return answer;
  }
}

/** One question to one model, with no tools and no memory. */
export function askClaude(model: string, system: string, question: string): Promise<{ answer: unknown; seconds: number; outputTokens: number; usd: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', ['-p', '--model', model, '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--output-format', 'json', '--system-prompt', system], { cwd: EMPTY, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill(), 180000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(out) as { result: string; is_error: boolean; duration_ms: number; total_cost_usd: number; usage?: { output_tokens: number } };
        if (r.is_error) throw new Error(r.result);
        resolve({ answer: parseDecision(r.result), seconds: r.duration_ms / 1000, outputTokens: r.usage?.output_tokens ?? 0, usd: r.total_cost_usd ?? 0 });
      } catch (e) { reject(new Error(`${(e as Error).message} ${err.slice(0, 200)}`)); }
    });
    child.stdin.end(question);
  });
}
