/**
 * Run history reading and refresh pacing for the Console (LLD-foundry-configurator-and-console, 9.4 and 13.3): a whole history
 * read in pages, of either source, and the backoff between refreshes of a run that is not yet terminal. Pure, apart from the
 * page reader passed in.
 */
import { FoundryApiError, type FoundryHistory, type FoundryHistoryPage } from "@unfurl/foundry-client";

/** The page size the Console reads a history in. */
export const HISTORY_PAGE_SIZE = 200;

/** The most pages read for one run (100,000 entries); past that the Console says the history is too long to show. */
export const MAX_HISTORY_PAGES = 500;

/**
 * Iterator over pages: reads the history from the start until `nextCursor` is null. A checkpoint history answers every
 * timeline entry in order; a stored-event history answers every event in position order. Either way the answer carries the
 * last page's run, counters, completeness and details, the newest the Console has read. A cursor that repeats, more than
 * {@link MAX_HISTORY_PAGES} pages, or a page of another source than the first (the assembly changed while it was read) is
 * an error, never a silently shortened or mixed history. The answer has the reader's own history type, so a reader of one
 * source answers that source.
 */
export async function readWholeHistory<History extends FoundryHistory<unknown>>(readPage: (page: FoundryHistoryPage) => Promise<History>): Promise<History> {
  const seen = new Set<string>();
  const first = await readPage({ limit: HISTORY_PAGE_SIZE });
  let page = first;
  const timeline = first.source === "CHECKPOINT" ? [...first.timeline] : [];
  const events = first.source === "EVENTS" ? [...first.events] : [];
  for (let pages = 1; page.nextCursor !== null; pages++) {
    if (pages >= MAX_HISTORY_PAGES) throw new Error(`The run's history has more than ${MAX_HISTORY_PAGES * HISTORY_PAGE_SIZE} entries; it is too long to show here.`);
    if (seen.has(page.nextCursor)) throw new Error("Foundry repeated a history cursor; the history cannot be read reliably.");
    seen.add(page.nextCursor);
    page = await readPage({ limit: HISTORY_PAGE_SIZE, after: page.nextCursor });
    if (page.source !== first.source) {
      throw new Error(`Foundry answered ${first.source} and then ${page.source} history for one run: its run-event store changed while the history was read. Reload to read it again.`);
    }
    if (page.source === "CHECKPOINT") timeline.push(...page.timeline);
    else events.push(...page.events);
  }
  // The last page of the reader's own type, with every page's entries: the same type the reader answers.
  return (page.source === "CHECKPOINT" ? { ...page, timeline } : { ...page, events }) as History;
}

/** A whole history, or the fact that retention removed it (`410 HISTORY_EXPIRED`, LLD 13.3). */
export type HistoryOrExpiry<Run> = { readonly expired: false; readonly history: FoundryHistory<Run> } | { readonly expired: true };

/**
 * Reads the whole history ({@link readWholeHistory}), answering Foundry's `410 HISTORY_EXPIRED` as an expiry the screen shows,
 * not as a failure: the run itself may still be served. Every other failure stays a failure.
 */
export async function readHistoryOrExpiry<Run>(readPage: (page: FoundryHistoryPage) => Promise<FoundryHistory<Run>>): Promise<HistoryOrExpiry<Run>> {
  try {
    return { expired: false, history: await readWholeHistory(readPage) };
  } catch (error) {
    if (error instanceof FoundryApiError && error.status === 410 && error.code === "HISTORY_EXPIRED") return { expired: true };
    throw error;
  }
}

/** The refresh delays of a non-terminal run: 1, 2, 4 and 8 seconds, then every 15 seconds. */
const POLL_DELAYS_MS = [1_000, 2_000, 4_000, 8_000] as const;
const POLL_STEADY_MS = 15_000;

/** The delay before refresh number `attempt` (0-based) of a run that is not yet terminal. */
export function pollDelayMs(attempt: number): number {
  return POLL_DELAYS_MS[attempt] ?? POLL_STEADY_MS;
}
