/**
 * Run history reading and refresh pacing for the Console (LLD-foundry-configurator-and-console, 9.4): the whole timeline read
 * in pages, and the backoff between refreshes of a run that is not yet terminal. Pure, apart from the page reader passed in.
 */
import type { FoundryHistory, FoundryHistoryPage } from "@unfurl/foundry-client";

/** The page size the Console reads a timeline in. */
export const HISTORY_PAGE_SIZE = 200;

/** The most pages read for one run (100,000 entries); past that the Console says the timeline is too long to show. */
export const MAX_HISTORY_PAGES = 500;

/**
 * Iterator over pages: reads the timeline from the start until `nextCursor` is null, and answers the last page's run and
 * counters (the newest) with every entry in order. A cursor that repeats, or more than {@link MAX_HISTORY_PAGES} pages, is
 * an error, never a silently shortened timeline.
 */
export async function readWholeHistory<Run>(readPage: (page: FoundryHistoryPage) => Promise<FoundryHistory<Run>>): Promise<FoundryHistory<Run>> {
  const seen = new Set<string>();
  let page = await readPage({ limit: HISTORY_PAGE_SIZE });
  const timeline = [...page.timeline];
  for (let pages = 1; page.nextCursor !== null; pages++) {
    if (pages >= MAX_HISTORY_PAGES) throw new Error(`The run's timeline has more than ${MAX_HISTORY_PAGES * HISTORY_PAGE_SIZE} entries; it is too long to show here.`);
    if (seen.has(page.nextCursor)) throw new Error("Foundry repeated a history cursor; the timeline cannot be read reliably.");
    seen.add(page.nextCursor);
    page = await readPage({ limit: HISTORY_PAGE_SIZE, after: page.nextCursor });
    timeline.push(...page.timeline);
  }
  return { ...page, timeline };
}

/** The refresh delays of a non-terminal run: 1, 2, 4 and 8 seconds, then every 15 seconds. */
const POLL_DELAYS_MS = [1_000, 2_000, 4_000, 8_000] as const;
const POLL_STEADY_MS = 15_000;

/** The delay before refresh number `attempt` (0-based) of a run that is not yet terminal. */
export function pollDelayMs(attempt: number): number {
  return POLL_DELAYS_MS[attempt] ?? POLL_STEADY_MS;
}
