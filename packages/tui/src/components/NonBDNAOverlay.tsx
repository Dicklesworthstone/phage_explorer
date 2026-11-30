import React, { useMemo } from 'react';
import { Box, Text, useInput } from 'ink';
import { usePhageStore } from '@phage-explorer/state';
import { analyzeNonBDNASequence } from '@phage-explorer/core';

interface NonBDNAOverlayProps { sequence: string }
export function NonBDNAOverlay({ sequence }: NonBDNAOverlayProps): React.ReactElement {
  const colors = usePhageStore(s => s.currentTheme).colors;
  const closeOverlay = usePhageStore(s => s.closeOverlay);
  const result = useMemo(() => {
    try {
      if (!sequence) throw new Error('No genome sequence is loaded.');
      return { analysis: analyzeNonBDNASequence(sequence), error: null };
    } catch (cause) { return { analysis: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [sequence]);
  useInput((_, key) => { if (key.escape) closeOverlay('non-b-dna'); });
  const structures = result.analysis?.structures ?? [];
  return <Box flexDirection="column" borderStyle="double" borderColor={colors.accent} paddingX={2} paddingY={1} width={80}>
    <Box justifyContent="space-between" marginBottom={1}>
      <Text color={colors.accent} bold>NON-B DNA MOTIF CANDIDATES</Text>
      <Text color={colors.textDim}>Esc to close</Text>
    </Box>
    {result.error ? <Text color={colors.warning}>{result.error}</Text> : <>
      <Text color={colors.textDim}>Sequence heuristics; uncalibrated scores, not demonstrated structures.</Text>
      <Text color={colors.text}>
        G4: {structures.filter(hit => hit.type === 'G4').length} | Z-DNA: {structures.filter(hit => hit.type === 'Z-DNA').length}
        {' '}| Inverted repeats: {structures.filter(hit => hit.type === 'Cruciform').length}
      </Text>
      <Text color={colors.textDim}>
        {result.analysis!.resolvedBases}/{result.analysis!.sequenceLength} resolved bases; ambiguous windows and repeats excluded.
      </Text>
      <Text color={colors.textDim} underline>First candidates in genomic order (1-based inclusive)</Text>
      {!structures.length && <Text color={colors.textDim}>No candidates pass the default settings.</Text>}
      {structures.slice(0, 6).map((hit, index) => <Box key={index} justifyContent="space-between">
        <Text color={hit.type === 'G4' ? colors.warning : colors.info}>
          {hit.type === 'Cruciform' ? 'Inverted repeat' : hit.type} ({hit.strand})
        </Text>
        <Text color={colors.text}>{(hit.start + 1).toLocaleString()}–{(hit.end + 1).toLocaleString()}</Text>
        <Text color={colors.textDim}>Score: {hit.score.toFixed(2)}</Text>
      </Box>)}
      {structures.length > 6 && <Text color={colors.textDim}>…and {structures.length - 6} more candidates.</Text>}
      <Text color={colors.textDim}>Scores are comparable only within a family. Use a research workflow for settings and portable JSON evidence.</Text>
    </>}
  </Box>;
}
