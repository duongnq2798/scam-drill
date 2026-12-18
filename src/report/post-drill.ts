import { scenarioById } from "../calls/call-context.js";
import type { Repo } from "../domain/repo.js";
import { isDrillOutcome, type CallRow, type Outcome } from "../domain/types.js";
import type { DrillObservation, ParentMemory } from "../memory/types.js";
import type { MiniLog } from "../relay/session.js";
import { redact } from "../safety/redact.js";
import { buildReport, type StopReason } from "./build-report.js";
import { cleanSigns, noSigns, type Signs, type SignsExtractor } from "./signs.js";

export interface PostDrillDeps {
  repo: Repo;
  memory: ParentMemory;
  signs: SignsExtractor;
  log: MiniLog;
}

const errText = (err: unknown) => (err instanceof Error ? err.name : "error");

/**
 * What runs after an enrollment drill closes with a drill outcome (ruling R47): the report signs from the redacted turns, then
 * the parent's memory, then the family report (ruling R48 included). CallEnd starts it without waiting for it, so the follow-ups
 * are never blocked or delayed; every error is logged with the call id only, never a number.
 *
 * Nothing runs for calls that never reached the parent (no_answer, voicemail, skipped, failed), for judge calls, for consent
 * and coach call-back rows (ruling R43), or for a call with no stored turns (a swept call; ruling R46).
 *
 * The drill's outcome is written to memory synchronously, before `run` first waits (SqliteMemory writes inside the call), so
 * the next drill, planned right after, is picked knowing this one; the observation is replaced with the signs once they are known.
 */
export class PostDrill {
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly d: PostDrillDeps) {}

  /**
   * `fromRestart`: the call was closed by the sweep or a restart, not by its engine (the outcome is a placeholder): the report
   * says the result is unclear. The parent must be told it was practice when the reveal was not spoken and either the outcome is
   * `stopped` or the enrollment is stopped / the number opted out (no call-back will ever reach them).
   */
  run(call: CallRow, outcome: Outcome, o: { revealSpoken: boolean; fromRestart?: boolean; stopReason?: StopReason | null }): Promise<void> {
    const p = this.steps(call, outcome, o).catch((err) => {
      this.d.log.error({ callId: call.id, err: errText(err) }, "post-drill step failed");
    });
    this.running.add(p);
    void p.finally(() => this.running.delete(p));
    return p;
  }

  /** Resolves once every step started so far has finished (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running]);
  }

  private async steps(call: CallRow, outcome: Outcome, o: { revealSpoken: boolean; fromRestart?: boolean; stopReason?: StopReason | null }): Promise<void> {
    const { repo, log } = this.d;
    if (call.kind !== "drill" || call.enrollmentId === null || !isDrillOutcome(outcome)) return;
    const turns = repo.turnsFor(call.id);
    if (turns.length === 0) return;
    const e = repo.enrollmentById(call.enrollmentId);
    const scenario = scenarioById(call.scenarioId);
    if (!e || !scenario) return;
    const variant = call.variant === "hard" ? "hard" : "easy";
    // Read now (the stop phrase is stored during the call, before it closes): no call-back will reach a stopped parent.
    const parentStopped = e.status === "stopped" || repo.isOptedOut(e.phoneHash);
    const at = call.startedAt ?? call.dueAt;
    const observation = (s: Signs): DrillObservation => ({ scenarioId: scenario.id, variant, outcome, signsNoticed: s.noticed, signsMissed: s.missed, at });

    // Synchronous part first (see the class comment): the outcome, before any await.
    const noted = this.d.memory.record(e.phoneHash, observation(noSigns()), call.id);
    try {
      await noted;
    } catch (err) {
      log.error({ callId: call.id, err: errText(err) }, "drill outcome could not be remembered");
    }

    let signs = noSigns();
    try {
      signs = cleanSigns(await this.d.signs.extract({ turns: turns.map((t) => ({ speaker: t.speaker, text: redact(t.textRedacted) })), scenario, lang: e.lang }), scenario);
    } catch (err) {
      log.warn({ callId: call.id, err: errText(err) }, "report signs failed; saving the report without signs");
    }
    try {
      await this.d.memory.record(e.phoneHash, observation(signs), call.id);
    } catch (err) {
      log.error({ callId: call.id, err: errText(err) }, "drill signs could not be remembered");
    }
    const report = buildReport({ outcome, scenario, variant, signs, parentFirstName: e.parentFirstName, lang: e.lang, revealSpoken: o.revealSpoken, at,
      fromRestart: o.fromRestart === true, parentStopped,
      // "will not be called again" only when it is true: the stop phrase really opted the number out
      stopReason: outcome === "inconclusive" ? (o.stopReason === "refusal" ? "refusal" : null)
        : outcome !== "stopped" ? null : o.stopReason === "distress" ? "distress" : o.stopReason === "stop_phrase" && parentStopped ? "stop_phrase" : null,
    });
    // revealSpoken is stored beside the report (never sent): the family page decides "please tell" when it is read (ruling R63).
    repo.saveReport(call.id, JSON.stringify({ ...report, revealSpoken: o.revealSpoken }));
    log.info({ callId: call.id, outcome, noticed: signs.noticed.length, missed: signs.missed.length }, "family report saved");
  }
}
