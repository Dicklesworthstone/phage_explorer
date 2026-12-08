import React, { useEffect, useState } from 'react';
import { exportJc69BranchFitTsv, type Jc69BranchFitOptions } from '../../../../core/src/analysis/phylogeny-likelihood-fit';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { ancestralBranchFitRequest, type AncestralRequest, type AncestralWork } from '../../workers/AncestralSession';
import { downloadString } from '../../utils/export';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';

interface Draft {
  startColumn:string; endColumn:string; gapPolicy:Jc69BranchFitOptions['gapPolicy'];
  maxBranchLength:string; maxIterations:string; tolerance:string; positiveStart:string;
}
const show=(value:number|null)=>value===null?'Impossible under original lengths':value.toPrecision(9);
function initial(accepted:AncestralWork):Draft {
  const options=accepted.branchFit?.result.options;
  return {startColumn:String(options?.startColumn??accepted.options.startColumn),endColumn:String(options?.endColumn??accepted.options.endColumn),
    gapPolicy:options?.gapPolicy??accepted.options.gapPolicy,maxBranchLength:String(options?.maxBranchLength??10),
    maxIterations:String(options?.maxIterations??50),tolerance:String(options?.tolerance??1e-8),positiveStart:String(options?.positiveStart??.01)};
}

/** The fit is a separately accepted parent. Form edits never alter its exports
 * or the later reconstruction's source, and refits use its original input. */
export function Jc69BranchFitPanel({accepted,busy,onRun,onError}:{accepted:AncestralWork;busy:boolean;
  onRun:(request:AncestralRequest)=>void;onError:(message:string|null)=>void}):React.ReactElement {
  const [draft,setDraft]=useState<Draft>(()=>initial(accepted));
  const [sitePage,setSitePage]=useState(0),[patternPage,setPatternPage]=useState(0);
  useEffect(()=>{setDraft(initial(accepted));setSitePage(0);setPatternPage(0);},[accepted]);
  const fit=accepted.branchFit,changed=JSON.stringify(draft)!==JSON.stringify(initial(accepted));
  const update=<K extends keyof Draft>(key:K,value:Draft[K])=>setDraft(current=>({...current,[key]:value}));
  const field:React.CSSProperties={display:'flex',flexDirection:'column',gap:'.25rem'};
  const save=(format:'json'|'tsv'|'newick')=>{
    if(!fit)return;
    try{
      const content=format==='json'?serializeAnalysisRecord(fit.record):format==='tsv'?exportJc69BranchFitTsv(fit):fit.result.fittedNewick+'\n';
      downloadString(content,format==='json'?'jc69-branch-fit-evidence.json':format==='tsv'?'jc69-branch-fit-evidence.tsv':'jc69-fitted-tree.nwk',
        format==='json'?'application/json':format==='tsv'?'text/tab-separated-values':'text/plain');
      onError(null);
    }catch(cause){onError(cause instanceof Error?cause.message:String(cause));}
  };
  return <section aria-label="Fixed-topology JC69 branch fitting" style={{display:'grid',gap:'.75rem'}}>
    <h4>Fit JC69 branch lengths</h4>
    <p>Estimate nonnegative branch lengths from this homologous alignment under equal base frequencies and equal substitution rates.
      The supplied topology and explicit root remain fixed. Inspect the accepted likelihood, convergence and boundary diagnostics before reconstructing ancestors.
      A converged local optimum is conditional on this topology and model; these fits provide no branch-length confidence intervals.</p>
    <form onSubmit={event=>{
      event.preventDefault();
      onRun(ancestralBranchFitRequest(accepted,{startColumn:Number(draft.startColumn),endColumn:Number(draft.endColumn),gapPolicy:draft.gapPolicy,
        maxBranchLength:Number(draft.maxBranchLength),maxIterations:Number(draft.maxIterations),tolerance:Number(draft.tolerance),positiveStart:Number(draft.positiveStart)}));
    }}><fieldset disabled={busy}><legend>Branch-fit settings</legend>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))',gap:'.75rem'}}>
        <label style={field}>First branch-fit alignment column<input type="number" min={1} max={accepted.columns} step={1} required value={draft.startColumn} onChange={event=>update('startColumn',event.target.value)}/></label>
        <label style={field}>Last branch-fit alignment column<input type="number" min={1} max={accepted.columns} step={1} required value={draft.endColumn} onChange={event=>update('endColumn',event.target.value)}/></label>
        <label style={field}>Branch-fit gap policy<select value={draft.gapPolicy} onChange={event=>update('gapPolicy',event.target.value as Draft['gapPolicy'])}>
          <option value="missing">Treat gaps as missing observations</option><option value="exclude-column">Exclude columns containing any gap</option></select></label>
        <label style={field}>Maximum branch length (substitutions/site)<input type="number" min={.000001} max={20} step="any" required value={draft.maxBranchLength} onChange={event=>update('maxBranchLength',event.target.value)}/></label>
        <label style={field}>Maximum fitting iterations<input type="number" min={1} max={200} step={1} required value={draft.maxIterations} onChange={event=>update('maxIterations',event.target.value)}/></label>
        <label style={field}>Fitting tolerance<input type="number" min={1e-12} max={.01} step="any" required value={draft.tolerance} onChange={event=>update('tolerance',event.target.value)}/></label>
        <label style={field}>Positive starting length for zero branches<input type="number" min={1e-12} max={Number(draft.maxBranchLength)||20} step="any" required value={draft.positiveStart} onChange={event=>update('positiveStart',event.target.value)}/></label>
      </div>
      <p>All lengths use substitutions/site. The fitting window and gap policy are recorded separately from subsequent reconstruction settings.
        Fitting accepts up to 32 matched tips and 4096 alignment columns per window, with a separate computation budget.
        Refitting uses the original supplied tree and alignment, including the verified rooted parent when present.</p>
      {changed&&<p data-testid="branch-fit-draft">Draft branch-fit settings are not applied. Accepted fit evidence, reconstruction and exports retain their original settings.</p>}
      <button type="submit">{fit?'Refit from original tree and alignment':'Fit JC69 branch lengths'}</button>
    </fieldset></form>
    {fit&&<section data-testid="jc69-branch-fit-result" data-result-id={fit.record.resultId} style={{display:'grid',gap:'.75rem'}}>
      <h5>Accepted fixed-topology branch fit</h5>
      <p>{fit.input.source.kind==='demo'?'SYNTHETIC INPUT — NOT EMPIRICAL PHYLOGENETIC EVIDENCE. ':''}
        {fit.input.name}. {fit.input.source.description}; {fit.input.source.reference}; {fit.input.source.license}.</p>
      <p>Fit window: {fit.result.options.startColumn}–{fit.result.options.endColumn}; gap policy: {fit.result.options.gapPolicy}.
        Maximum length: {fit.result.options.maxBranchLength} substitutions/site; iteration limit: {fit.result.options.maxIterations};
        tolerance: {fit.result.options.tolerance}; positive start: {fit.result.options.positiveStart}.</p>
      <p data-testid="branch-fit-convergence"><strong>{fit.result.stopReason==='converged'?'Convergence criterion reached'
        :fit.result.stopReason==='iteration-limit'?'Iteration limit reached; convergence is not established'
        :'Numerical limit reached; the previous monotone fit was retained and convergence is not established'}.</strong>{' '}
        {fit.result.iterations} iterations; {fit.result.coordinateUpdates} coordinate updates; {fit.result.likelihoodEvaluations} likelihood evaluations.
        Zero or upper-bound edges and flat directions require interpretation within these bounds; they are not confidence intervals or proof of absent evolution.</p>
      <table aria-label="Branch-fit likelihood comparison"><thead><tr><th>Lengths</th><th>Window log likelihood</th></tr></thead><tbody>
        <tr><th>Original supplied</th><td data-testid="branch-fit-original-likelihood">{show(fit.result.originalLogLikelihood)}</td></tr>
        <tr><th>Initialized for optimization</th><td>{show(fit.result.startingLogLikelihood)}</td></tr>
        <tr><th>Accepted fitted</th><td data-testid="branch-fit-fitted-likelihood">{show(fit.result.fittedLogLikelihood)}</td></tr>
      </tbody></table>
      <p>Log-likelihood improvement over original lengths: {fit.result.improvement===null?'Unavailable because the original tree gave zero likelihood':show(fit.result.improvement)}.</p>
      <p data-testid="branch-fit-root-constraint">{fit.result.rootConstraint.kind==='degree-two'
        ?`The degree-two root splits one fitted unrooted edge between ${fit.result.rootConstraint.children.join(' and ')}. First-child fraction ${fit.result.rootConstraint.firstFraction} is ${fit.result.rootConstraint.fractionDefaulted?'the recorded equal-split fallback for a zero original edge':'retained from the original lengths'}. The likelihood identifies the combined length, not the root placement.`
        :`The explicit root remains at supplied vertex ${fit.result.rootConstraint.node}. No root is estimated by this reversible model.`}</p>
      <div style={{overflowX:'auto'}}><table aria-label="Every original and fitted branch"><caption>One length parameter per unrooted edge, in substitutions/site.
        The two limbs of a degree-two root share one total and the recorded fixed fraction; original and fitted rooted trees are available below.</caption><thead><tr>
        <th>Edge</th><th>Endpoints</th><th>Rooted child nodes</th><th>Original length</th><th>Starting length</th><th>Fitted length</th><th>Boundary</th><th>Flat</th>
      </tr></thead><tbody>{fit.result.edges.map(edge=><tr key={edge.id}>
        <th>{edge.id}</th><td>{edge.a}{edge.aLabel?` (${edge.aLabel})`:''} ↔ {edge.b}{edge.bLabel?` (${edge.bLabel})`:''}</td><td>{edge.rootedChildren.join(', ')}</td><td>{show(edge.originalLength)}</td>
        <td>{show(edge.startingLength)}</td><td>{show(edge.fittedLength)}</td><td>{edge.boundary??'Interior'}</td><td>{edge.flat?'Yes':'No'}</td>
      </tr>)}</tbody></table></div>
      <p data-testid="branch-fit-coverage">{fit.result.analyzedColumns} analyzed columns; {fit.result.excludedColumns} excluded columns; {fit.result.patterns.length} distinct observation patterns.
        Pattern weights count original columns. Ambiguous and missing observations remain explicit.</p>
      <details><summary>All fitting columns and weighted patterns</summary>
        <table aria-label="Branch-fit alignment columns"><thead><tr><th>Alignment column</th><th>Pattern index</th><th>Exclusion</th></tr></thead><tbody>
          {fit.result.sites.slice(sitePage*50,(sitePage+1)*50).map(site=><tr key={site.column}><td>{site.column}</td><td>{site.pattern??'None'}</td><td>{site.exclusion??'Included'}</td></tr>)}
        </tbody></table>
        {fit.result.sites.length>50&&<div><button type="button" disabled={!sitePage} onClick={()=>setSitePage(sitePage-1)}>Previous fitting columns</button>{' '}
          {sitePage+1}/{Math.ceil(fit.result.sites.length/50)}{' '}<button type="button" disabled={(sitePage+1)*50>=fit.result.sites.length} onClick={()=>setSitePage(sitePage+1)}>Next fitting columns</button></div>}
        <p>Pattern observation order: {fit.result.tipOrder.join(', ')}. Observations are hexadecimal compatibility masks: A=1, C=2, G=4, T=8;
          ambiguous bases combine those bits, and f allows any base or a missing observation. They are not reconstructed sequences.</p>
        <div style={{overflowX:'auto'}}><table aria-label="Branch-fit weighted observation patterns"><thead><tr><th>Index</th><th>Observation masks</th><th>Column weight</th><th>Original per-site log likelihood</th><th>Fitted per-site log likelihood</th></tr></thead><tbody>
          {fit.result.patterns.slice(patternPage*50,(patternPage+1)*50).map((pattern,index)=><tr key={patternPage*50+index}><td>{patternPage*50+index}</td><td>{pattern.observations}</td>
            <td>{pattern.weight}</td><td>{show(pattern.originalLogLikelihood)}</td><td>{show(pattern.fittedLogLikelihood)}</td></tr>)}
        </tbody></table></div>
        {fit.result.patterns.length>50&&<div><button type="button" disabled={!patternPage} onClick={()=>setPatternPage(patternPage-1)}>Previous fitting patterns</button>{' '}
          {patternPage+1}/{Math.ceil(fit.result.patterns.length/50)}{' '}<button type="button" disabled={(patternPage+1)*50>=fit.result.patterns.length} onClick={()=>setPatternPage(patternPage+1)}>Next fitting patterns</button></div>}
      </details>
      <details><summary>Complete optimization trace</summary><table aria-label="Branch-fit convergence trace"><thead><tr><th>Iteration</th><th>Log likelihood</th><th>Improvement</th><th>Maximum length change</th></tr></thead><tbody>
        {fit.result.trace.map(step=><tr key={step.iteration}><td>{step.iteration}</td><td>{show(step.logLikelihood)}</td><td>{show(step.improvement)}</td><td>{show(step.maxLengthChange)}</td></tr>)}
      </tbody></table></details>
      {fit.result.warnings.map(warning=><p key={warning} role="status">{warning}</p>)}
      <details><summary>Complete accepted fit and numerical diagnostics</summary><pre style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(fit.result,null,2)}</pre></details>
      <details><summary>Original and fitted rooted Newick</summary>
        <p>Original tree</p><pre style={{whiteSpace:'pre-wrap'}}>{fit.input.tree.newick}</pre>
        <p>Accepted fitted tree</p><pre style={{whiteSpace:'pre-wrap'}}>{fit.result.fittedNewick}</pre>
      </details>
      <details><summary>Original branch-fit source and provenance</summary><pre style={{whiteSpace:'pre-wrap'}}>{JSON.stringify({
        source:fit.input.source,tree:fit.input.tree,alignment:{method:fit.input.alignment.method,reference:fit.input.alignment.reference},
        sourceKind:fit.source.kind,rootedResultId:fit.rootedResultId,unrootedResultId:fit.unrootedResultId,
      },null,2)}</pre></details>
      <div><button type="button" disabled={busy} onClick={()=>save('json')}>Export branch-fit evidence JSON</button>{' '}
        <button type="button" disabled={busy} onClick={()=>save('tsv')}>Export branch-fit evidence TSV</button>{' '}
        <button type="button" disabled={busy} onClick={()=>save('newick')}>Export fitted Newick only (no parent lineage)</button></div>
      <p>Evidence JSON retains every original and fitted branch, accepted fit settings and complete source chain for fresh replay.
        The TSV is a complete numerical projection. Standalone Newick carries the fitted tree without its alignment, likelihood evidence or parent lineage.</p>
      <AnalysisRecordDetails record={fit.record}/>
    </section>}
  </section>;
}
