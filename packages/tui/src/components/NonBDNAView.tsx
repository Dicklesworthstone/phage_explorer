import React, { useMemo } from 'react';
import { Box, Text, useInput } from 'ink';
import { usePhageStore } from '@phage-explorer/state';
import { analyzeNonBDNASequence } from '@phage-explorer/core';

export function NonBDNAView({ sequence }: { sequence: string }): React.ReactElement {
  const closeOverlay = usePhageStore(s => s.closeOverlay);
  const colors = usePhageStore(s => s.currentTheme).colors;
  useInput((_, key) => { if (key.escape) closeOverlay('non-b-dna'); });
  const result = useMemo(() => {
    try {
      if (!sequence) throw new Error('No genome sequence is loaded.');
      return { analysis: analyzeNonBDNASequence(sequence), error: null };
    } catch (cause) { return { analysis: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [sequence]);
  const structures = result.analysis?.structures ?? [];
  const mapWidth = 60, map = Array<string>(mapWidth).fill('·');
  for (const hit of structures) {
    const index = Math.floor(hit.start / sequence.length * mapWidth);
    if (index >= mapWidth) continue;
    if (hit.type === 'G4') map[index] = hit.strand === '+' ? '▲' : '▼';
    else if (hit.type === 'Z-DNA' && !['▲', '▼'].includes(map[index])) map[index] = 'Z';
    else if (map[index] === '·') map[index] = 'I';
  }
  return <Box flexDirection="column" borderStyle="double" borderColor={colors.accent} paddingX={1} width={80}>
    <Box justifyContent="space-between" marginBottom={1}>
      <Text color={colors.accent} bold>NON-B DNA MOTIF MAP</Text><Text color={colors.textDim}>Esc to close</Text>
    </Box>
    {result.error ? <Text color={colors.warning}>{result.error}</Text> : <>
      <Text color={colors.textDim}>▲/▼ G4 strand · Z dinucleotide score · I inverted repeat</Text>
      <Text>{map.map((symbol, index) => <Text key={index}
        color={symbol === '▲' ? colors.geneForward : symbol === '▼' ? colors.geneReverse : symbol === 'Z' ? colors.warning : colors.textDim}>
        {symbol}
      </Text>)}</Text>
      <Text color={colors.text}>
        G4: {structures.filter(hit => hit.type === 'G4').length} | Z-DNA: {structures.filter(hit => hit.type === 'Z-DNA').length}
        {' '}| Inverted repeats: {structures.filter(hit => hit.type === 'Cruciform').length}
      </Text>
      <Text color={colors.textDim}>{result.analysis!.resolvedBases}/{result.analysis!.sequenceLength} resolved bases. Ambiguous windows and repeats are excluded.</Text>
      <Text color={colors.text} bold>First candidates in genomic order (1-based inclusive)</Text>
      {!structures.length && <Text color={colors.textDim}>No candidates pass the default settings.</Text>}
      {structures.slice(0, 5).map((hit, index) => <Box key={index} justifyContent="space-between">
        <Text color={colors.textDim}>{(hit.start + 1).toLocaleString()}–{(hit.end + 1).toLocaleString()} bp</Text>
        <Text color={hit.type === 'G4' ? colors.geneForward : colors.warning}>
          {hit.type === 'Cruciform' ? 'Inverted repeat' : hit.type} ({hit.strand})
        </Text>
        <Text color={colors.textMuted}>Score: {hit.score.toFixed(2)}</Text>
      </Box>)}
      <Text color={colors.textDim}>Motif hypotheses, not demonstrated folds. Different families have different score scales.</Text>
      <Text color={colors.textDim}>Research workflows retain effective settings, exact input and replayable evidence.</Text>
    </>}
  </Box>;
}
