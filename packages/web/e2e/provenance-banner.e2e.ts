import { test, expect, type Page, type Route, type TestInfo } from '@playwright/test';
import { expectExplorerIdentity, setupTestHarness } from './e2e-harness';

/**
 * The banner must describe the data that was actually used.
 *
 * The phylodynamics overlay printed a green "REAL DATA" banner over a tree
 * built from hashes of accession strings. Deleting the hash was necessary and
 * not sufficient: unavailable data must remain unavailable until a user
 * explicitly selects an illustration. Real retrieved sequences must retain
 * a usable source cohort and an explicitly limited similarity preview.
 * Missing or mismatched FASTA records must never yield an accepted cohort.
 *
 * That is what this file checks, and it checks it by CONTROLLING the network
 * rather than hoping. A test that merely opens the overlay and reads the banner
 * asserts nothing about correctness: it passes whichever path happened to run,
 * and on a machine with no network it would pass while permanently exercising
 * one branch. Both branches are forced here.
 *
 * No-claim line: this proves the banner tracks the data source. It does not
 * prove the analysis behind the banner is correct; the distance matrix and the
 * clock are covered by unit tests in packages/core. Raw NCBI genomes do not
 * enter the clock, skyline or selection analyses.
 */

/**
 * The app registers a service worker (VitePWA). Requests that originate inside
 * a service worker are not seen by `page.route`, so without this the mocks
 * below are silently bypassed and the overlay sits in its loading state
 * forever. Blocking the worker keeps the network under the test's control.
 *
 * This is not testing around a bug: offline behaviour has its own specs. Here
 * the subject is which provenance the overlay claims for the data it used, and
 * that requires deciding what the network returns.
 */
test.use({ serviceWorkers: 'block' });

/**
 * One worker for this file.
 *
 * The repo runs `fullyParallel: true` with four workers locally, which put
 * three browsers through a 10 MB SQLite load at once. The overlay then genuinely
 * sat in its loading state past the timeout and the run failed for a reason
 * that had nothing to do with provenance. 'default' mode runs these in order in
 * a single worker; unlike 'serial' it does not skip the rest when one fails, so
 * each still reports its own result.
 */
test.describe.configure({ mode: 'default' });

const NCBI_GLOB = 'https://eutils.ncbi.nlm.nih.gov/**';

async function bootstrap(page: Page, testInfo: TestInfo): Promise<void> {
  // Seed BEFORE the first navigation rather than setting storage and reloading.
  // The reload cost a second full boot of the app, including a 10 MB SQLite
  // load, and doubled every test's runtime for no added coverage.
  await page.addInitScript(() => {
    localStorage.setItem(
      'phage-explorer-main-prefs',
      JSON.stringify({ experienceLevel: 'power' })
    );
    // Each Playwright test starts with a fresh browser context.
  });

  await page.goto('/?phage=lambda&model=0');
  await expectExplorerIdentity(page, testInfo);

  const skip = page.locator('button:has-text("Skip")').first();
  if (await skip.isVisible().catch(() => false)) await skip.click();

}

async function openPhylodynamics(page: Page) {
  // Click the toolbar button rather than pressing Ctrl+K.
  //
  // The global hotkey is attached by an effect, so immediately after a reload
  // there is a window in which the app looks ready and the shortcut does
  // nothing. The button is part of the rendered header: if it is visible, it
  // works. Hotkey coverage belongs to hotkeys-stack.e2e.ts, not here.
  const paletteButton = page.getByRole('button', { name: /command palette/i }).first();
  await paletteButton.waitFor({ timeout: 30000 });
  await paletteButton.click();

  const palette = page.locator('[data-testid="overlay-commandPalette"]');
  await palette.waitFor({ timeout: 30000 });

  const input = page.locator('[data-testid="command-palette-input"]');
  await input.waitFor({ timeout: 30000 });
  await input.fill('phylodynamics');

  // The list filters asynchronously, and on a loaded machine the first render
  // can lag the keystroke. 10 s was not enough on the third phase.
  const item = palette.locator('[role="option"]', { hasText: /Phylodynamics/i }).first();
  await expect(item).toBeVisible({ timeout: 30000 });
  await item.click();

  const overlay = page.locator('[data-testid="overlay-phylodynamics"]');
  await overlay.waitFor({ timeout: 20000 });
  const catalogScope = overlay.locator('summary').filter({ hasText: 'Existing catalog search and method scope' });
  if (await catalogScope.count()) {
    await catalogScope.click();
    await overlay.getByRole('button', { name: 'Open existing NCBI phylogeny search' }).click();
  }

  // Wait for the POSITIVE settled condition, not for LOADING to disappear.
  //
  // `toBeHidden` succeeds when the element does not exist, so a check for
  // "LOADING is hidden" passes vacuously in the instant between the overlay
  // mounting and its loading state rendering. That is not hypothetical: it let
  // a phase read the overlay mid-fetch and assert against "LOADING: Searching
  // NCBI...". Waiting for the banner itself cannot pass early.
  await expect(overlay.getByText(/DATA UNAVAILABLE|REAL DATA/i).first()).toBeVisible({
    timeout: 120000,
  });
  return overlay;
}

/**
 * Build an NCBI route handler.
 *
 * `fastaCount` controls how many of the requested accessions actually come back
 * as FASTA, which is what separates a complete fetch from a partial one.
 */
function mockNcbi(
  accessions: string[],
  dates: string[],
  fastaCount: number,
  uidBase: number
) {
  const sequences = accessions.map((_, i) =>
    'ACGTTGCAAGGCTTACGCATTGCA'.repeat(120 + i * 7) + 'ACGT'.repeat(i + 1));
  return async (route: Route) => {
    const url = route.request().url();

    if (url.includes('esearch.fcgi')) {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          esearchresult: {
            count: String(accessions.length),
            idlist: accessions.map((_, i) => String(uidBase + i)),
          },
        }),
      });
    }

    if (url.includes('esummary.fcgi')) {
      const result: Record<string, unknown> = {
        uids: accessions.map((_, i) => String(uidBase + i)),
      };
      accessions.forEach((acc, i) => {
        result[String(uidBase + i)] = {
          uid: String(uidBase + i),
          // Metadata and FASTA refer to exactly the same sequence version and
          // full length. The client rejects inconsistent or partial cohorts.
          caption: acc,
          accessionversion: `${acc}.1`,
          title: `Synthetic phage record ${acc}`,
          organism: 'Escherichia phage lambda',
          subtype: 'collection_date',
          subname: dates[i],
          createdate: dates[i].replace(/-/g, '/'),
          slen: String(sequences[i].length),
        };
      });
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result }) });
    }

    if (url.includes('efetch.fcgi')) {
      const fasta = accessions
        .slice(0, fastaCount)
        .map((acc, i) => {
          return `>${acc}.1 synthetic test record\n${sequences[i].match(/.{1,70}/g)!.join('\n')}\n`;
        })
        .join('');
      return route.fulfill({ contentType: 'text/plain', body: fasta });
    }

    return route.abort();
  };
}

/**
 * Move to a different phage so the overlay re-runs its analysis.
 *
 * This replaced a `page.reload()` between phases. A reload re-initialised the
 * whole app -- three inits pushed the test past a five-minute budget and made
 * it unusable in CI, which runs at 180 s per test. Switching phage costs a
 * click: the overlay's effect keys on the phage, so it re-analyses, and the
 * accepted source cohort is bound to that phage and repository instance.
 */
async function switchPhage(page: Page, pattern: RegExp): Promise<void> {
  // Close the overlay so the list is reachable.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid="overlay-phylodynamics"]')).toBeHidden({
    timeout: 30000,
  });

  const item = page.locator('[data-testid="phage-list-item"]', { hasText: pattern }).first();
  await item.waitFor({ timeout: 30000 });
  await item.click();

  await expect(page.getByRole('heading', { level: 1 })).toContainText(pattern, {
    timeout: 30000,
  });
}

/**
 * One test, three phases.
 *
 * Each phase needs a different network, but they do NOT need a different
 * browser. Split across three tests, each got a fresh context and paid the full
 * cost of downloading and parsing the 3.8 MB database again -- about 170 s per
 * test, most of it identical setup. Reloading inside one context reads the
 * database back from IndexedDB instead, so the expensive boot happens once.
 *
 * The phases stay independent in what they assert: each reroutes the network
 * from scratch and changes the accepted source, so no phase can pass on a result the
 * previous one produced.
 */
test('the provenance banner tracks the data that was actually used', async ({
  page,
}, testInfo) => {
  // Set the budget here rather than relying on the CLI flag.
  //
  // CI runs the suite with --timeout=180000, which is ample for the specs it
  // was tuned for. This one boots the app, loads a 10 MB database, and then
  // runs three network scenarios; the first boot alone can take two minutes on
  // a loaded machine. Declaring the requirement in the spec means it cannot be
  // silently starved by a flag set for other files.
  test.setTimeout(600_000);

  const { finalize } = setupTestHarness(page, testInfo);

  // ---------------------------------------------------------------------
  // Phase 1: every NCBI call fails. The common case in practice -- offline, a
  // rate-limited endpoint, or a phage with too few dated records.
  // ---------------------------------------------------------------------
  await page.route(NCBI_GLOB, route => route.abort());

  await bootstrap(page, testInfo);
  let overlay = await openPhylodynamics(page);
  let body = (await overlay.innerText()).replace(/\s+/g, ' ');

  expect(body, 'a failed fetch must not leave a REAL DATA claim up').not.toMatch(
    /\bREAL DATA\b/
  );
  expect(body).toMatch(/DATA UNAVAILABLE/);
  await expect(overlay.getByRole('img', { name: /UPGMA/ })).toHaveCount(0);
  await overlay.getByRole('button', { name: 'Show synthetic phylodynamics illustration' }).click();
  await expect(overlay).toContainText('15 synthetic 300-base sequences');
  await expect(overlay.getByRole('img', { name: /Synthetic UPGMA tree illustration/ })).toBeVisible();

  // ---------------------------------------------------------------------
  // Phase 2: six dated records with six FASTA bodies of DIFFERENT lengths,
  // which is the real shape of GenBank records for one phage and the shape the
  // old aligned-only path could not handle. If the alignment-free matrix were
  // ever unwired, the similarity preview would be unavailable, failing this
  // phase. An accepted source cohort alone does not prove a preview was drawn.
  //
  // Six, not five: a test sitting exactly on the minimum tells you nothing
  // about which side of it the code is on.
  // ---------------------------------------------------------------------
  const accessions = ['NC_TEST01', 'NC_TEST02', 'NC_TEST03', 'NC_TEST04', 'NC_TEST05', 'NC_TEST06'];
  const years = [2011, 2013, 2015, 2017, 2019, 2021];

  await page.unroute(NCBI_GLOB);
  await page.route(
    NCBI_GLOB,
    mockNcbi(accessions, years.map(y => `${y}-06-01`), accessions.length, 1000)
  );

  await switchPhage(page, /T4/i);
  overlay = await openPhylodynamics(page);
  await expect(overlay.getByRole('img', { name: /Mash and UPGMA similarity dendrogram/ })).toBeVisible({ timeout: 120000 });
  body = (await overlay.innerText()).replace(/\s+/g, ' ');

  // This is what makes phase 1 meaningful. If the overlay could never reach the
  // real path in this harness, phase 1 would pass trivially and prove nothing.
  expect(body, 'real sequences must produce a REAL DATA banner').toMatch(/\bREAL DATA\b/);

  expect(body).toContain(`${accessions.length} complete, accession-matched sequence records`);
  expect(body).toContain(`Mash/UPGMA similarity preview: ${accessions.length} records`);
  await expect(overlay.getByRole('button', { name: /Clock|Skyline/ })).toHaveCount(0);
  expect(body).not.toContain('Clock R²'); expect(body).not.toContain('dN/dS:');
  await expect(overlay.getByRole('button', { name: 'Export source cohort JSON' })).toBeVisible();

  // The original date reports remain visible in the source records.
  await overlay.locator('summary').filter({ hasText: 'Every record, collection-date precision and preview exclusion' }).click();
  body = (await overlay.innerText()).replace(/\s+/g, ' ');
  expect(body).toContain(String(Math.min(...years)));
  expect(body).toContain(String(Math.max(...years)));

  // ---------------------------------------------------------------------
  // Phase 3: the search finds eight records, only six FASTA bodies come back.
  // A partial response cannot produce an accession-matched source cohort.
  // ---------------------------------------------------------------------
  const found = 8;
  const returned = 6;
  const partial = Array.from({ length: found }, (_, i) => `NC_PART${String(i).padStart(2, '0')}`);

  await page.unroute(NCBI_GLOB);
  await page.route(
    NCBI_GLOB,
    mockNcbi(
      partial,
      partial.map((_, i) => `${2010 + i}-06-01`),
      returned,
      2000
    )
  );

  await switchPhage(page, /T7/i);
  overlay = await openPhylodynamics(page);
  body = (await overlay.innerText()).replace(/\s+/g, ' ');

  expect(body).toContain('DATA UNAVAILABLE');
  expect(body).toContain('omitted requested accession');
  expect(body).not.toMatch(/\bREAL DATA\b|\bDEMO MODE\b/);
  await expect(overlay.getByTestId('ncbi-source-cohort')).toHaveCount(0);
  await expect(overlay.getByRole('button', { name: /^Export / })).toHaveCount(0);

  await finalize();
});
