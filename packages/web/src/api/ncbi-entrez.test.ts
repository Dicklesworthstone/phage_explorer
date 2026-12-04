import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { parseTemporalSampleTable } from '../../../core/src/analysis/temporal-signal';
import { createNCBISourceCohort, exportNCBICohortDates, exportNCBICohortFasta,
  exportNCBICohortMetadata, fetchDatedPhageSequences, fetchSequencesFasta, searchNucleotide,
  NCBI_COHORT_LIMITS, ncbiExactDayExclusion, parseNCBICollectionDate, parseNCBIFasta } from './ncbi-entrez';
import { resetNCBIRateLimit } from './rate-limit';
import type { APIResult, NCBIFastaData, NCBISequenceRecord, PhylodynamicsData } from './types';

const retrievedAt = '2026-12-03T12:00:00.000Z';
function record(accession: string, sequence: string, date?: string): NCBISequenceRecord {
  return { accession, title: 'Supplied record', organism: 'Fixture phage', collection_date: date,
    sequence_length: sequence.length, create_date: '2020/01/01', update_date: '2026/01/01' };
}
function discovery(records: NCBISequenceRecord[]): PhylodynamicsData {
  return { query: 'Fixture phage', retrievedAt, searchUrl: 'https://example.invalid/search',
    summaryUrls: ['https://example.invalid/summary'], queryTranslation: 'fixture query',
    totalSearchResults: records.length, requestedIds: records.map((_, index) => String(index + 1)),
    sequences: records.map(row => ({ ...row, collectionDate: parseNCBICollectionDate(row.collection_date) })) };
}
function fasta(text: string, accessions: string[]): NCBIFastaData {
  return { text, url: 'https://example.invalid/fasta', retrievedAt, records: parseNCBIFasta(text, accessions) };
}
function accepted<T>(result: APIResult<T>): T {
  if (!result.success) throw new Error(result.error.message);
  return result.data;
}
async function withFetch(replacement: typeof fetch, run: () => Promise<void>) {
  const previous = globalThis.fetch; globalThis.fetch = replacement; resetNCBIRateLimit();
  try { await run(); } finally { globalThis.fetch = previous; resetNCBIRateLimit(); }
}

describe('NCBI source collection dates', () => {
  it('preserves raw years, months, days and UTC time precision without invented collection days', () => {
    for (const [raw, precision, earliest, latest] of [
      [' 2024 ', 'year', '2024-01-01T00:00:00.000Z', '2024-12-31T23:59:59.999Z'],
      ['Feb-2024', 'month', '2024-02-01T00:00:00.000Z', '2024-02-29T23:59:59.999Z'],
      ['2024-02', 'month', '2024-02-01T00:00:00.000Z', '2024-02-29T23:59:59.999Z'],
      ['29-Feb-2024', 'day', '2024-02-29T00:00:00.000Z', '2024-02-29T23:59:59.999Z'],
      ['2024-02-29', 'day', '2024-02-29T00:00:00.000Z', '2024-02-29T23:59:59.999Z'],
      ['2024-02-29T00Z', 'hour', '2024-02-29T00:00:00.000Z', '2024-02-29T00:59:59.999Z'],
      ['2024-02-29T23:59Z', 'minute', '2024-02-29T23:59:00.000Z', '2024-02-29T23:59:59.999Z'],
      ['2024-02-29T23:59:59Z', 'second', '2024-02-29T23:59:59.000Z', '2024-02-29T23:59:59.999Z'],
    ]) expect(parseNCBICollectionDate(raw)).toEqual({ raw, precision, earliest, latest, reason: null });
    expect(ncbiExactDayExclusion(parseNCBICollectionDate('2024'))).toContain('year precision');
    expect(ncbiExactDayExclusion(parseNCBICollectionDate('2024-02'))).toContain('month precision');
    expect(ncbiExactDayExclusion(parseNCBICollectionDate('2024-02-29'))).toBeNull();
  });

  it('retains valid range bounds and visibly excludes malformed, missing and unsupported reports', () => {
    expect(parseNCBICollectionDate('2020/2022')).toEqual({ raw: '2020/2022', precision: 'range',
      earliest: '2020-01-01T00:00:00.000Z', latest: '2022-12-31T23:59:59.999Z', reason: null });
    expect(parseNCBICollectionDate('Feb-2024/Mar-2024')).toMatchObject({ precision: 'range', latest: '2024-03-31T23:59:59.999Z' });
    for (const raw of [null, '', 'not collected', 'missing: control sample', '2023-02-29', '2024-04-31', '2024-13',
      '2024-01-01T24Z', '2024-01-01T12:60Z', '2024-01-01T12:00+02:00', '2024/2020', '2024/2024',
      'Feb-2024/2024-03', '2024/2025/2026', '03/04/2024', '2024-2-1']) {
      const value = parseNCBICollectionDate(raw);
      expect(value).toMatchObject({ raw, precision: 'unavailable', earliest: null, latest: null });
      expect(value.reason).toBeTruthy();
    }
  });
});

describe('NCBI accession-matched complete FASTA', () => {
  it('retains every base beyond the old 30kb truncation and accepts declared NCBI pipe identifiers', () => {
    const dna = 'acgtryswkmbdhvn'.repeat(2400);
    const text = `\ufeff>gi|123|ref|NC_001416.1| original header\r\n${dna}\r\n>AB123456.2 other\r\nATGN\r\n`;
    const parsed = parseNCBIFasta(text, ['AB123456.2', 'NC_001416.1']);
    expect(parsed.map(row => row.accession)).toEqual(['NC_001416.1', 'AB123456.2']);
    expect(parsed[0].sequence).toBe(dna.toUpperCase()); expect(parsed[0].sequence.length).toBe(36000);
    expect(parsed[0].header).toBe('gi|123|ref|NC_001416.1| original header');
    expect(parseNCBIFasta('>gb|AB123456.2|LOCUS\nACGT\n', ['AB123456'])[0])
      .toMatchObject({ requestedAccession: 'AB123456', accession: 'AB123456.2' });
  });

  it('rejects wrong versions, ambiguous, duplicate, unexpected, missing and malformed source records', () => {
    for (const text of [
      '>NC_001416.2\nACGT\n', '>NC_001416\nACGT\n', '>OTHER.1\nACGT\n',
      '>NC_001416.1\nACGT\n>NC_001416.1\nAAAA\n', '>lcl|NC_001416.1\nACGT\n',
      '>ref|NC_001416.1|gb|OTHER.1|\nACGT\n', '>garbage|ref|NC_001416.1|\nACGT\n', '>NC_001416.1\n', '>NC_001416.1\nAC-G\n',
      '>NC_001416.1\nACGU\n', 'network error', 'ACGT\n>NC_001416.1\nACGT\n',
    ]) expect(() => parseNCBIFasta(text, ['NC_001416.1'])).toThrow();
    expect(() => parseNCBIFasta('>NC_001416.1\nACGT\n', ['NC_001416.1', 'AB123456.2'])).toThrow(/omitted/);
    expect(() => parseNCBIFasta('>NC_001416.1\nACGT\n', ['NC_001416', 'NC_001416.1'])).toThrow(/overlapping/);
    expect(() => parseNCBIFasta('A'.repeat(NCBI_COHORT_LIMITS.fastaBytes + 1), ['NC_001416.1'])).toThrow(/No sequence was truncated/);
  });

  it('fetches complete source bytes with versioned request IDs and propagates visible response/size errors', async () => {
    const dna = 'ACGT'.repeat(8000), original = `>NC_001416.1 source\r\n${dna}\r\n`;
    const urls: string[] = [];
    await withFetch((async (url: URL | RequestInfo) => { urls.push(String(url)); return new Response(original); }) as typeof fetch, async () => {
      const result = accepted(await fetchSequencesFasta(['NC_001416.1']));
      expect(result.text).toBe(original); expect(result.records[0].sequence).toBe(dna);
      expect(new URL(urls[0]).searchParams.get('id')).toBe('NC_001416.1');
      expect(new URL(urls[0]).searchParams.has('seq_stop')).toBe(false);
    });
    await withFetch((async () => new Response(original, { headers: { 'content-length': String(NCBI_COHORT_LIMITS.fastaBytes + 1) } })) as typeof fetch, async () => {
      const result = await fetchSequencesFasta(['NC_001416.1']);
      expect(result.success).toBe(false); if (!result.success) expect(result.error.message).toContain('No sequence was truncated');
    });
    await withFetch((async () => new Response('offline', { status: 503 })) as typeof fetch, async () => {
      const result = await fetchSequencesFasta(['NC_001416.1']);
      expect(result.success).toBe(false); if (!result.success) expect(result.error.code).toBe('HTTP_503');
    });
  });

  it('cancels a streamed response and does not issue fetches after pre-cancellation', async () => {
    let called = 0, cancelled = false;
    const controller = new AbortController();
    await withFetch((async () => { called++; return new Response(new ReadableStream({
      start(stream) { stream.enqueue(new TextEncoder().encode('>NC_001416.1\nACGT\n')); },
      cancel() { cancelled = true; },
    })); }) as typeof fetch, async () => {
      const pending = fetchSequencesFasta(['NC_001416.1'], controller.signal);
      await new Promise(resolve => setTimeout(resolve, 5)); controller.abort();
      const result = await pending; expect(result.success).toBe(false); expect(cancelled).toBe(true);
      const prior = called;
      expect((await fetchSequencesFasta(['NC_001416.1'], AbortSignal.abort())).success).toBe(false);
      expect(called).toBe(prior);
    });
  });
});

describe('portable NCBI source cohorts', () => {
  it('retains all reported dates, exact headers/body, versioned identities and independently checked digests', async () => {
    const text = '>gi|12|ref|NC_001416.1| literal source\r\natgcn\r\n>AB123456.2\r\nAAAA\r\n';
    const inputs = discovery([record('AB123456.2', 'AAAA'), record('NC_001416.1', 'ATGCN', '2024')]);
    const sources = fasta(text, inputs.sequences.map(row => row.accession));
    sources.records[0].sequence = 'A'; // A derived buffer cannot replace the original export.
    const cohort = await createNCBISourceCohort(inputs, sources);
    expect(cohort.fasta.text).toBe(text);
    expect(cohort.fasta.sha256).toBe(createHash('sha256').update(text).digest('hex'));
    expect(cohort.records[0].sequenceSha256).toBe(createHash('sha256').update('ATGCN').digest('hex'));
    expect(cohort.records.map(row => row.metadata.collectionDate.raw)).toEqual(['2024', null]);
    expect(cohort.records.map(row => row.sequenceLength)).toEqual([5, 4]);
    expect(cohort.records.every(row => row.exactDayExclusion)).toBe(true);
    expect(JSON.parse(JSON.stringify(cohort))).toEqual(cohort);
    expect(exportNCBICohortFasta(cohort)).toBe('>NC_001416.1\nATGCN\n>AB123456.2\nAAAA\n');
    expect(exportNCBICohortMetadata(cohort)).toContain('year');
    expect(exportNCBICohortMetadata(cohort)).toContain('No collection date was supplied.');
    inputs.sequences[0].organism = 'mutated after acceptance';
    expect(cohort.records[1].metadata.organism).toBe('Fixture phage');
  });

  it('exports a table that the real local temporal parser accepts without inventing precision', async () => {
    const dates = ['2024', 'Feb-2024', '29-Feb-2024', '2020/2024', '2024-02-29T12:00Z', undefined, '0999', '3001'];
    const inputs = discovery(dates.map((date, index) => record(`AB${100000 + index}.1`, 'ACGT', date)));
    const text = inputs.sequences.map(row => `>${row.accession}\nACGT\n`).join('');
    const cohort = await createNCBISourceCohort(inputs, fasta(text, inputs.sequences.map(row => row.accession)));
    const table = exportNCBICohortDates(cohort), samples = parseTemporalSampleTable(table);
    expect(samples.map(row => row.id)).toEqual(inputs.sequences.map(row => row.accession));
    expect(samples.map(row => row.collectionDate)).toEqual(['2024', '2024-02', '2024-02-29', null, null, null, null, null]);
    expect(samples[3].dateSource).toContain('2020/2024');
    expect(samples[4].dateSource).toContain('Timestamp precision retained');
    expect(samples[6].dateSource).toContain('outside the local temporal parser range');
    expect(samples.every(row => row.dateSource.length <= 2000)).toBe(true);
  });

  it('refuses metadata/sequence length disagreement and cancelled cohort publication', async () => {
    const inputs = discovery([record('NC_001416.1', 'ACGTA', '2024-01-01')]);
    const source = fasta('>NC_001416.1\nACGT\n', ['NC_001416.1']);
    await expect(createNCBISourceCohort(inputs, source)).rejects.toThrow(/length mismatch/);
    await expect(createNCBISourceCohort(inputs, source, AbortSignal.abort())).rejects.toThrow();
  });

  it('retrieves raw summary qualifiers and accession versions, including missing and invalid dates', async () => {
    const urls: string[] = [];
    await withFetch((async (url: URL | RequestInfo) => {
      urls.push(String(url));
      if (String(url).includes('esearch')) return Response.json({ esearchresult: { count: '2', idlist: ['1', '2'], querytranslation: 'declared query' } });
      return Response.json({ result: {
        '1': { caption: 'NC_001416', accessionversion: 'NC_001416.1', title: 'One', organism: 'Phage', slen: '4', subtype: 'collection_date|host', subname: 'Feb-2024|reported host' },
        '2': { caption: 'AB123456', accessionversion: 'AB123456.2', title: 'Two', organism: 'Phage', slen: 4, subtype: 'collection_date', subname: 'not collected' },
      } });
    }) as typeof fetch, async () => {
      const value = accepted(await fetchDatedPhageSequences('Fixture phage', 2));
      expect(value.query).toBe('Fixture phage'); expect(value.sequences.length).toBe(2);
      expect(value.sequences.map(row => row.accession)).toEqual(['NC_001416.1', 'AB123456.2']);
      expect(value.sequences.map(row => row.collectionDate.raw)).toEqual(['Feb-2024', 'not collected']);
      expect(value.sequences.map(row => row.collectionDate.precision)).toEqual(['month', 'unavailable']);
      expect(value.sequences[0].host).toBe('reported host');
      expect(value.searchUrl).toBe(urls[0]); expect(value.summaryUrls).toEqual([urls[1]]);
    });
  });

  it('refuses invalid discovery counts rather than exporting misleading search provenance', async () => {
    for (const count of [undefined, '', 'one', '-1', '1x', '9007199254740992', '0']) {
      await withFetch((async () => Response.json({ esearchresult: { count, idlist: ['1'] } })) as typeof fetch, async () => {
        const result = await searchNucleotide('Fixture phage');
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error.message).toContain('invalid total record count');
      });
    }
  });
});
