import { admiralQuestion, journalEntry } from './briefing.ts';
import type { Briefing, Setup } from './campaign.ts';
import { type Admiral, type Decision, type Report, checkDecision } from './orders.ts';

/** A Claude model reached through the development server on this computer (see vite.config.ts). */
export class RemoteAdmiral implements Admiral {
  readonly name: string;
  private readonly briefing: Briefing;
  private readonly setup: Setup;
  private readonly journal: string[] = [];
  private last: { minutes: number; decision: Decision } | null = null;
  constructor(model: string, briefing: Briefing, setup: Setup) { this.name = model; this.briefing = briefing; this.setup = setup; }
  async decide(report: Report): Promise<Decision> {
    if (this.last) this.journal.push(journalEntry(this.last.minutes, this.last.decision, report.news.filter((n) => n.startsWith('Staff: ')).map((n) => n.slice(7))));
    const response = await fetch('/api/admiral', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: this.name, briefing: this.briefing, setup: this.setup, question: admiralQuestion(report, this.journal) }) });
    if (!response.ok) throw new Error(await response.text());
    const { decision } = checkDecision(await response.json());
    this.last = { minutes: report.minutes, decision };
    return decision;
  }
}
