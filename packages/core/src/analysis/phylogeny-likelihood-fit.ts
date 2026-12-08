/** Fixed-topology JC69 maximum-likelihood branch fitting and its complete ancestral lineage.
 * This estimator neither searches topology nor fits a clock, substitution parameters,
 * site rates or uncertainty. Numerical methods have their own portable identities.
 */
import { parseTemporalNewick, type TemporalNode } from './temporal-signal';
import { parseAncestralFasta, validateAncestralDataset, resolveAncestralOptions,
  reconstructJc69AncestorsDeterministic, type AncestralDataset, type AncestralOptions,
  type AncestralResult } from './ancestral-reconstruction';
import { prepareRootedAncestralDataset, type RootedAncestralSource } from './phylogeny-rooting';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord,
  type AnalysisRecord } from '../analysis-result';
import { deterministicExp, deterministicExpm1, deterministicLog } from './deterministic-math';

export const JC69_BRANCH_FIT_METHOD = { id:'jc69-fixed-topology-branch-fit',version:'1',
  implementation:'Fixed-topology JC69; nonredundant unrooted edges; bounded concave coordinate maximization; exact pattern weights; portable binary64 arithmetic' } as const;
export const FITTED_ANCESTRAL_METHOD = { id:'jc69-fitted-ancestral',version:'1',
  implementation:'Fresh full parent branch-fit replay; portable JC69 two-pass ancestral states and joint edge endpoints; supplied root fraction retained' } as const;
export const JC69_BRANCH_FIT_LIMITS = { tips:32,window:4096,iterations:200,work:200000000,
  bytes:2*1024*1024,recordBytes:10*1024*1024 } as const;
export interface Jc69BranchFitOptions {
  startColumn:number; endColumn:number; gapPolicy:'missing'|'exclude-column';
  maxBranchLength:number; maxIterations:number; tolerance:number; positiveStart:number;
}
export type Jc69BranchFitSource = {kind:'ancestral';input:AncestralDataset}
  | ({kind:'rooted-nj'} & RootedAncestralSource);
export interface Jc69BranchFitEdge {
  id:string; a:string; b:string; aLabel:string|null;bLabel:string|null;rootedChildren:string[];
  originalLength:number; startingLength:number; fittedLength:number;
  boundary:'zero'|'upper'|null; flat:boolean;
}
export type Jc69RootConstraint = {kind:'vertex';node:string}
  | {kind:'degree-two';children:[string,string];firstFraction:number;fractionDefaulted:boolean};
export interface Jc69BranchFitSite {column:number;pattern:number|null;exclusion:'gap'|'all-missing'|null}
export interface Jc69BranchFitPattern {
  observations:string;weight:number;originalLogLikelihood:number|null;fittedLogLikelihood:number;
}
export interface Jc69BranchFitTrace {iteration:number;logLikelihood:number;improvement:number;maxLengthChange:number}
export interface Jc69BranchFitResult {
  options:Jc69BranchFitOptions;tipOrder:string[];alignmentColumns:number;analyzedColumns:number;excludedColumns:number;
  originalNewick:string;fittedNewick:string;edges:Jc69BranchFitEdge[];rootConstraint:Jc69RootConstraint;
  sites:Jc69BranchFitSite[];patterns:Jc69BranchFitPattern[];
  originalLogLikelihood:number|null;startingLogLikelihood:number;fittedLogLikelihood:number;improvement:number|null;
  iterations:number;coordinateUpdates:number;likelihoodEvaluations:number;work:number;
  stopReason:'converged'|'iteration-limit'|'numerical-limit';trace:Jc69BranchFitTrace[];warnings:string[];
}
export interface Jc69BranchFitExperiment {
  source:Jc69BranchFitSource;input:AncestralDataset;fittedInput:AncestralDataset;
  result:Jc69BranchFitResult;record:AnalysisRecord;rootedResultId?:string;unrootedResultId?:string;
}
export interface PreparedFittedAncestral {
  input:AncestralDataset;branchFit:Jc69BranchFitExperiment;branchFitSource:{content:string};
  branchFitResultId:string;rootedResultId?:string;unrootedResultId?:string;
}
export interface FittedAncestralExperiment extends PreparedFittedAncestral {result:AncestralResult;record:AnalysisRecord}

const MASKS:Record<string,number>={A:1,C:2,G:4,T:8,R:5,Y:10,S:6,W:9,K:12,M:3,B:14,D:13,H:11,V:7,N:15,'?':15,'-':15};
const COORDINATE_STEPS=64;
const LOG4=deterministicLog(4),LOG3=deterministicLog(3);
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const same=(a:unknown,b:unknown)=>JSON.stringify(analysisJson(a))===JSON.stringify(analysisJson(b));
function keys(value:Record<string,unknown>,allowed:string[],name:string):void {
  if(Object.keys(value).some(key=>!allowed.includes(key)))throw new Error('Unsupported '+name+' field.');
}
function finite(value:unknown,min:number,max:number,name:string):number {
  if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)throw new Error(name+' must be between '+min+' and '+max+'.');
  return value;
}
export function resolveJc69BranchFitOptions(columns:number,value:unknown={}):Jc69BranchFitOptions {
  if(!plain(value))throw new Error('Branch-fit settings must be an object.');
  keys(value,['startColumn','endColumn','gapPolicy','maxBranchLength','maxIterations','tolerance','positiveStart'],'branch-fit parameter');
  const base=resolveAncestralOptions(columns,{startColumn:value.startColumn??1,
    endColumn:value.endColumn??Math.min(columns,JC69_BRANCH_FIT_LIMITS.window),gapPolicy:value.gapPolicy??'missing'});
  const maxBranchLength=finite(value.maxBranchLength??10,1e-6,20,'Maximum branch length');
  const maxIterations=finite(value.maxIterations??50,1,JC69_BRANCH_FIT_LIMITS.iterations,'Maximum iterations');
  if(!Number.isSafeInteger(maxIterations))throw new Error('Maximum iterations must be an integer.');
  return {startColumn:base.startColumn,endColumn:base.endColumn,gapPolicy:base.gapPolicy,maxBranchLength,maxIterations,
    tolerance:finite(value.tolerance??1e-8,1e-12,.01,'Convergence tolerance'),
    positiveStart:finite(value.positiveStart??.01,1e-12,maxBranchLength,'Positive starting length')};
}

interface FitNode {id:string;label:string|null;length:number;children:number[];parent:number|null;tip:number|null}
interface FitEdge {id:string;a:number;b:number;children:number[];original:number}
interface Neighbor {node:number;edge:number}
interface FitTree {nodes:FitNode[];edges:FitEdge[];adjacent:Neighbor[][];tips:string[];root:Jc69RootConstraint}
function fitTree(root:TemporalNode):FitTree {
  const nodes:FitNode[]=[],tips:string[]=[];
  const visit=(node:TemporalNode,parent:number|null):number=>{
    const index=nodes.length,tip=node.children.length?null:tips.length;
    if(tip!==null)tips.push(node.label!);
    nodes.push({id:'n'+index,label:node.label,length:node.length,children:[],parent,tip});
    nodes[index].children=node.children.map(child=>visit(child,index));return index;
  };
  visit(root,null);
  if(tips.length>JC69_BRANCH_FIT_LIMITS.tips)throw new Error('JC69 branch fitting supports at most 32 tips; no taxa are silently removed.');
  const edges:FitEdge[]=[],adjacent:Neighbor[][]=nodes.map(()=>[]);
  const add=(a:number,b:number,children:number[],original:number)=>{
    const index=edges.length;edges.push({id:'e'+index,a,b,children,original});
    adjacent[a].push({node:b,edge:index});adjacent[b].push({node:a,edge:index});
  };
  let constraint:Jc69RootConstraint={kind:'vertex',node:'n0'};
  const collapsed=nodes[0].children.length===2?nodes[0].children:null;
  if(collapsed){
    const [a,b]=collapsed,total=nodes[a].length+nodes[b].length;
    const firstFraction=total?nodes[a].length/total:.5;
    if(nodes[a].length>0&&firstFraction===0||nodes[b].length>0&&firstFraction===1)
      throw new Error('The supplied positive root limbs have an unrepresentable fraction at binary64 precision; no root placement is silently collapsed.');
    constraint={kind:'degree-two',children:[nodes[a].id,nodes[b].id],firstFraction,fractionDefaulted:total===0};
    add(a,b,[a,b],total);
  }
  for(let node=1;node<nodes.length;node++)if(!collapsed?.includes(node))add(nodes[node].parent!,node,[node],nodes[node].length);
  return {nodes,edges,adjacent,tips,root:constraint};
}

function direction(tree:FitTree,edge:number,node:number):number {return 2*edge+(tree.edges[edge].a===node?0:1);}
/** A changed edge leaves its two incoming sides valid. Every message pointing
 * away from it depends on the changed transition and must be recomputed. */
function invalidateFrom(tree:FitTree,edge:number,valid:boolean[]):void {
  const walk=(node:number,from:number)=>{
    for(const next of tree.adjacent[node])if(next.edge!==from){
      valid[direction(tree,next.edge,node)]=false;walk(next.node,next.edge);
    }
  };
  walk(tree.edges[edge].a,edge);walk(tree.edges[edge].b,edge);
}
/** Simulate the exact cache dependencies before allocating any pattern messages.
 * Assume every attempted coordinate changes, all 64 bisections are needed, and
 * the full requested iteration count runs. Flat edges/early stops only cost less.
 */
function preflightWork(tree:FitTree,patterns:number,iterations:number):number {
  const valid=tree.edges.flatMap(()=>[false,false]);let perPattern=0;
  const side=(edge:number,node:number)=>{
    const key=direction(tree,edge,node);if(valid[key])return;
    let children=0;
    for(const next of tree.adjacent[node])if(next.edge!==edge){children++;side(next.edge,next.node);}
    perPattern+=4*(children+1);valid[key]=true;
  };
  const full=()=>{side(0,tree.edges[0].a);side(0,tree.edges[0].b);perPattern+=16;};
  // Original, bounded and (if necessary) explicitly positive starts.
  for(let start=0;start<3;start++){valid.fill(false);full();}
  for(let iteration=0;iteration<iterations;iteration++){
    for(let edge=0;edge<tree.edges.length;edge++){
      side(edge,tree.edges[edge].a);side(edge,tree.edges[edge].b);
      perPattern+=16+COORDINATE_STEPS+8;
      invalidateFrom(tree,edge,valid);
    }
    full();
  }
  // A numerical rollback can invalidate every message before the final audit.
  valid.fill(false);
  for(let edge=0;edge<tree.edges.length;edge++){
    side(edge,tree.edges[edge].a);side(edge,tree.edges[edge].b);perPattern+=16;
  }
  full();
  const work=perPattern*patterns;
  if(!Number.isSafeInteger(work)||work>JC69_BRANCH_FIT_LIMITS.work)
    throw new Error('Requested JC69 fit exceeds the bounded pattern/edge/iteration work budget. Select a narrower interval or fewer maximum iterations; no columns or patterns are subsampled.');
  return work;
}

function logAdd(a:number,b:number):number {
  if(a===-Infinity)return b;if(b===-Infinity)return a;
  const high=Math.max(a,b);return high+deterministicLog(1+deterministicExp(Math.min(a,b)-high));
}
function logFour(values:Float64Array,offset:number):number {
  const maximum=Math.max(values[offset],values[offset+1],values[offset+2],values[offset+3]);
  if(maximum===-Infinity)return maximum;
  let sum=0;for(let state=0;state<4;state++)if(values[offset+state]!==-Infinity)sum+=deterministicExp(values[offset+state]-maximum);
  return maximum+deterministicLog(sum);
}
interface Transition {logZ:number;logDifferent:number}
function transition(length:number):Transition {
  if(length===0)return {logZ:0,logDifferent:-Infinity};
  const q=-deterministicExpm1(-4*length/3),different=q/4;
  return {logZ:q===1?-Infinity:deterministicLog(1-q),
    // The first omitted term is O(t) relative to t/3; only a subnormal
    // different-state probability reaches this branch.
    logDifferent:different?deterministicLog(different):deterministicLog(length)-LOG3};
}
interface Coefficients {same:Float64Array;different:Float64Array;flat:boolean}
class Likelihood {
  readonly valid:boolean[];
  readonly cache:Array<Float64Array|undefined>;
  work=0;evaluations=0;
  constructor(readonly tree:FitTree,readonly observations:string[],readonly weights:number[],readonly lengths:number[]){
    this.valid=tree.edges.flatMap(()=>[false,false]);this.cache=this.valid.map(()=>undefined);
  }
  charge(units:number):void {
    this.work+=units;
    if(this.work>JC69_BRANCH_FIT_LIMITS.work)throw new Error('JC69 likelihood work budget exhausted; no partial fit is published.');
  }
  reset(lengths:number[]):void {this.lengths.splice(0,this.lengths.length,...lengths);this.valid.fill(false);}
  change(edge:number,length:number):void {this.lengths[edge]=length;invalidateFrom(this.tree,edge,this.valid);}
  side(edge:number,node:number):Float64Array {
    const key=direction(this.tree,edge,node);
    if(this.valid[key])return this.cache[key]!;
    const children=this.tree.adjacent[node].filter(next=>next.edge!==edge);
    const incoming=children.map(next=>({values:this.side(next.edge,next.node),transition:transition(this.lengths[next.edge])}));
    const values=this.cache[key]??new Float64Array(this.observations.length*4);this.cache[key]=values;
    this.charge(this.observations.length*4*(children.length+1));
    const tip=this.tree.nodes[node].tip;
    for(let pattern=0;pattern<this.observations.length;pattern++){
      const offset=pattern*4,mask=tip===null?15:parseInt(this.observations[pattern][tip],16);
      for(let state=0;state<4;state++)values[offset+state]=mask&(1<<state)?0:-Infinity;
      for(const child of incoming){
        if(child.transition.logDifferent===-Infinity){
          for(let state=0;state<4;state++)values[offset+state]+=child.values[offset+state];
        }else{
          const mass=child.transition.logDifferent+logFour(child.values,offset);
          for(let state=0;state<4;state++)values[offset+state]+=logAdd(child.transition.logZ+child.values[offset+state],mass);
        }
      }
    }
    this.valid[key]=true;return values;
  }
  patternLikelihoods():number[] {
    const edge=this.tree.edges[0],left=this.side(0,edge.a),right=this.side(0,edge.b),matrix=transition(this.lengths[0]);
    this.charge(this.observations.length*16);this.evaluations++;
    const result:number[]=[],joint=new Float64Array(4);
    for(let pattern=0;pattern<this.observations.length;pattern++){
      const offset=4*pattern,mass=matrix.logDifferent+logFour(right,offset);
      for(let state=0;state<4;state++)joint[state]=left[offset+state]+(matrix.logDifferent===-Infinity
        ?right[offset+state]:logAdd(matrix.logZ+right[offset+state],mass));
      result.push(logFour(joint,0)-LOG4);
    }
    return result;
  }
  total(values:number[]):number {let sum=0;for(let i=0;i<values.length;i++)sum+=this.weights[i]*values[i];return sum;}
  coefficients(edge:number):Coefficients {
    const branch=this.tree.edges[edge],left=this.side(edge,branch.a),right=this.side(edge,branch.b);
    this.charge(this.observations.length*16);
    const same=new Float64Array(this.observations.length),different=new Float64Array(this.observations.length);
    let flat=true;
    for(let pattern=0;pattern<this.observations.length;pattern++){
      const offset=4*pattern,maximumA=Math.max(left[offset],left[offset+1],left[offset+2],left[offset+3]),
        maximumB=Math.max(right[offset],right[offset+1],right[offset+2],right[offset+3]);
      if(maximumA===-Infinity||maximumB===-Infinity)throw new Error('An impossible conditional subtree survived positive initialization.');
      const a=[0,1,2,3].map(state=>left[offset+state]===-Infinity?0:deterministicExp(left[offset+state]-maximumA));
      const b=[0,1,2,3].map(state=>right[offset+state]===-Infinity?0:deterministicExp(right[offset+state]-maximumB));
      for(let i=0;i<4;i++)for(let j=0;j<4;j++)if(i===j)same[pattern]+=a[i]*b[j];else different[pattern]+=a[i]*b[j];
      // A constant conditional vector makes this site's length information
      // exactly zero; enforce the algebraic identity without summation jitter.
      if(a.every(value=>value===a[0])||b.every(value=>value===b[0]))different[pattern]=3*same[pattern];
      if(different[pattern]!==3*same[pattern])flat=false;
    }
    return {same,different,flat};
  }
  score(coefficients:Coefficients,length:number):number {
    this.charge(this.weights.length);this.evaluations++;
    const q=-deterministicExpm1(-4*length/3);let sum=0;
    for(let pattern=0;pattern<this.weights.length;pattern++){
      const a=coefficients.same[pattern],b=coefficients.different[pattern],slope=b-3*a;
      if(slope===0)continue;
      const denominator=a*(4-3*q)+b*q;
      if(denominator===0)return slope>0?Infinity:-Infinity;
      sum+=this.weights[pattern]*slope/denominator;
    }
    return sum;
  }
  gain(coefficients:Coefficients,oldLength:number,newLength:number):number {
    this.charge(this.weights.length*2);this.evaluations+=2;
    const oldQ=-deterministicExpm1(-4*oldLength/3),newQ=-deterministicExpm1(-4*newLength/3);let sum=0;
    for(let pattern=0;pattern<this.weights.length;pattern++){
      const a=coefficients.same[pattern],b=coefficients.different[pattern];
      const oldDenominator=a*(4-3*oldQ)+b*oldQ,newDenominator=a*(4-3*newQ)+b*newQ;
      if(oldDenominator===0&&newDenominator===0)throw new Error('Branch coordinate cannot represent the supplied conditional likelihood.');
      sum+=this.weights[pattern]*(deterministicLog(newDenominator)-deterministicLog(oldDenominator));
    }
    return sum;
  }
  optimum(coefficients:Coefficients,oldLength:number,maximum:number):number {
    if(coefficients.flat)return oldLength;
    let candidate:number;
    if(this.score(coefficients,0)<=0)candidate=0;
    else if(this.score(coefficients,maximum)>=0)candidate=maximum;
    else{
      let low=0,high=maximum;
      for(let step=0;step<COORDINATE_STEPS;step++){
        const middle=(low+high)/2;if(middle===low||middle===high)break;
        if(this.score(coefficients,middle)>0)low=middle;else high=middle;
      }
      candidate=(low+high)/2;
    }
    return candidate===oldLength||this.gain(coefficients,oldLength,candidate)<=0?oldLength:candidate;
  }
}

function fittedNewick(tree:FitTree,lengths:number[]):string {
  const nodeLengths=tree.nodes.map(node=>node.length);
  tree.edges.forEach((edge,index)=>{
    if(edge.children.length===2&&tree.root.kind==='degree-two'){
      const first=lengths[index]*tree.root.firstFraction,second=lengths[index]-first;
      if(lengths[index]>0&&(tree.root.firstFraction>0&&first===0||tree.root.firstFraction<1&&second===0))
        throw new Error('The fitted positive root total cannot preserve its supplied fraction without root-limb underflow; no fitted tree or ancestral handoff is published.');
      nodeLengths[edge.children[0]]=first;nodeLengths[edge.children[1]]=second;
    }else nodeLengths[edge.children[0]]=lengths[index];
  });
  const label=(value:string|null)=>value===null?'':"'"+value.replace(/'/g,"''")+"'";
  const render=(index:number):string=>{
    const node=tree.nodes[index],body=(node.children.length?'('+node.children.map(render).join(',')+')':'')+label(node.label);
    return body+(node.parent===null?'':':'+String(nodeLengths[index]));
  };
  return render(0)+';';
}

export function fitJc69Branches(raw:AncestralDataset,settings:unknown={},progress:(phase:string)=>void=()=>{}):Jc69BranchFitResult {
  const input=validateAncestralDataset(raw),rows=parseAncestralFasta(input.alignment.fasta),tree=fitTree(parseTemporalNewick(input.tree.newick));
  const options=resolveJc69BranchFitOptions(rows[0].sequence.length,settings),aligned=tree.tips.map(id=>rows.find(row=>row.id===id)!.sequence);
  const sites:Jc69BranchFitSite[]=[],observations:string[]=[],weights:number[]=[],lookup=new Map<string,number>();
  progress('Preparing every selected alignment column and exact observation-pattern weight');
  for(let column=options.startColumn;column<=options.endColumn;column++){
    const letters=aligned.map(sequence=>sequence[column-1]);
    const masks=letters.map(letter=>MASKS[letter]);let pattern:number|null=null;
    const exclusion=options.gapPolicy==='exclude-column'&&letters.includes('-')?'gap':masks.every(mask=>mask===15)?'all-missing':null;
    if(!exclusion){
      const key=masks.map(mask=>mask.toString(16)).join('');pattern=lookup.get(key)??null;
      if(pattern===null){pattern=observations.length;lookup.set(key,pattern);observations.push(key);weights.push(0);}
      weights[pattern]++;
    }
    sites.push({column,pattern,exclusion});
  }
  if(!observations.length)throw new Error('No informative alignment columns remain under the declared interval/gap policy.');
  preflightWork(tree,observations.length,options.maxIterations);
  const likelihood=new Likelihood(tree,observations,weights,tree.edges.map(edge=>edge.original));
  const originalPatterns=likelihood.patternLikelihoods(),original=likelihood.total(originalPatterns);
  let starting=tree.edges.map(edge=>Math.min(edge.original,options.maxBranchLength));
  likelihood.reset(starting);let startPatterns=likelihood.patternLikelihoods(),start=likelihood.total(startPatterns);
  const positiveInitialization=!Number.isFinite(start);
  if(positiveInitialization){
    starting=starting.map(length=>Math.max(length,options.positiveStart));likelihood.reset(starting);
    startPatterns=likelihood.patternLikelihoods();start=likelihood.total(startPatterns);
  }
  if(!Number.isFinite(start))throw new Error('Positive bounded JC69 initialization did not produce a finite likelihood.');
  let current=start,iterations=0,coordinateUpdates=0,stopReason:Jc69BranchFitResult['stopReason']='iteration-limit';
  const analyzedColumns=weights.reduce((sum,weight)=>sum+weight,0);
  const trace:Jc69BranchFitTrace[]=[{iteration:0,logLikelihood:start,improvement:0,maxLengthChange:0}];
  for(let iteration=1;iteration<=options.maxIterations;iteration++){
    progress('Fitting fixed-topology JC69 branch lengths: sweep '+iteration+'/'+options.maxIterations);
    const before=[...likelihood.lengths];let maximumChange=0;
    for(let edge=0;edge<tree.edges.length;edge++){
      const old=likelihood.lengths[edge],coefficients=likelihood.coefficients(edge);
      const next=likelihood.optimum(coefficients,old,options.maxBranchLength);
      if(next!==old){likelihood.change(edge,next);coordinateUpdates++;maximumChange=Math.max(maximumChange,Math.abs(next-old));}
    }
    const after=likelihood.total(likelihood.patternLikelihoods());iterations=iteration;
    if(!Number.isFinite(after))throw new Error('Branch fitting produced a nonfinite likelihood; no fit is published.');
    if(after<current){
      if(current-after>1e-9*Math.max(1,Math.abs(current)))throw new Error('JC69 coordinate fit failed its monotone-likelihood diagnostic.');
      likelihood.reset(before);stopReason='numerical-limit';
      trace.push({iteration,logLikelihood:current,improvement:0,maxLengthChange:0});break;
    }
    const improvement=after-current;current=after;
    trace.push({iteration,logLikelihood:current,improvement,maxLengthChange:maximumChange});
    if(maximumChange<=options.tolerance&&improvement/analyzedColumns<=options.tolerance){stopReason='converged';break;}
  }
  const edges=tree.edges.map((edge,index):Jc69BranchFitEdge=>({id:edge.id,a:tree.nodes[edge.a].id,b:tree.nodes[edge.b].id,
    aLabel:tree.nodes[edge.a].label,bLabel:tree.nodes[edge.b].label,rootedChildren:edge.children.map(child=>tree.nodes[child].id),
    originalLength:edge.original,startingLength:starting[index],fittedLength:likelihood.lengths[index],
    boundary:likelihood.lengths[index]===0?'zero':likelihood.lengths[index]===options.maxBranchLength?'upper':null,
    flat:likelihood.coefficients(index).flat}));
  const finalPatterns=likelihood.patternLikelihoods();current=likelihood.total(finalPatterns);
  if(!Number.isFinite(current))throw new Error('Final branch-fit likelihood is nonfinite.');
  const warnings=[
    'Branch lengths maximize a bounded JC69 likelihood conditionally on the supplied topology, observed alignment, gap policy and equal independent site rates. No topology search, clock, root inference, substitution-parameter estimation, rate mixture, branch confidence interval or model-adequacy test is performed.',
    'Coordinate maximization has a concave one-edge objective in the JC69 transition probability; repeated sweeps provide a local conditional fit, not a certificate of the globally best tree or joint optimum. Convergence requires both maximum branch change and log-likelihood improvement per retained column to meet the recorded tolerance.',
    'All retained original columns contribute with their exact pattern multiplicity. IUPAC symbols constrain tip states; N and ? are missing; gaps follow the recorded policy. Fully missing and explicitly gap-excluded columns retain their original coordinates but do not inform the fit.',
    'An upper-bound branch can indicate saturation or weak identification; its finite value is a search bound, not evidence of a precisely measured evolutionary length. A flat conditional edge carries no represented length information with the other branches fixed; its current length is retained.',
    'Likelihoods and derivatives use versioned fixed-operation binary64 arithmetic. The evaluation count includes coordinate-score and objective evaluations. The fit does not propagate branch-estimation uncertainty into subsequent ancestral probabilities.',
    ...(tree.root.kind==='degree-two'?['The two limbs adjacent to the supplied degree-two root identify one unrooted total under this reversible model. Their original fraction is fixed, not inferred; both rooted limbs are reconstructed from that single fitted total.']:['The supplied root remains at its original vertex; likelihood does not establish that root as biologically correct.']),
    ...(tree.root.kind==='degree-two'&&tree.root.fractionDefaulted?['Both original root limbs were zero; an explicit equal one-half fraction is used to preserve the root during fitting.']:[]),
    ...(positiveInitialization?['The bounded supplied starting tree had zero likelihood. Every shorter edge was raised to the recorded positiveStart before optimization; original and initialized lengths and likelihoods remain separate.']:[]),
    ...(tree.edges.some(edge=>edge.original>options.maxBranchLength)?['Some supplied unrooted lengths exceeded maxBranchLength and were clipped only for initialization. Original evidence is retained; the constrained fit need not improve an original tree outside its declared search region.']:[]),
    ...(stopReason==='iteration-limit'?['The requested iteration limit was reached. This is the best accepted bounded fit so far, not a convergence claim.']:[]),
    ...(stopReason==='numerical-limit'?['A sweep reached floating-point likelihood resolution; its tiny decrease was rejected and the previous monotone fit retained. This is a numerical stop, not a convergence certificate.']:[]),
    ...(edges.every(edge=>edge.flat)?['Every fitted edge is conditionally flat. These observations do not identify evolutionary lengths under the chosen model.']:[]),
  ];
  return {options,tipOrder:tree.tips,alignmentColumns:rows[0].sequence.length,analyzedColumns,excludedColumns:sites.length-analyzedColumns,
    originalNewick:input.tree.newick,fittedNewick:fittedNewick(tree,likelihood.lengths),edges,rootConstraint:tree.root,sites,
    patterns:observations.map((observations,index)=>({observations,weight:weights[index],
      originalLogLikelihood:Number.isFinite(originalPatterns[index])?originalPatterns[index]:null,fittedLogLikelihood:finalPatterns[index]})),
    originalLogLikelihood:Number.isFinite(original)?original:null,startingLogLikelihood:start,fittedLogLikelihood:current,
    improvement:Number.isFinite(original)?current-original:null,iterations,coordinateUpdates,likelihoodEvaluations:likelihood.evaluations,
    work:likelihood.work,stopReason,trace,warnings};
}

const REFERENCES=[{id:'10.1007/BF01734359',version:'Felsenstein-1981',
  description:'Evolutionary trees from DNA sequences: a maximum likelihood approach. Fixed-tree likelihood sums all ancestral nucleotide assignments.'},
  {id:'substitution-model',version:'JC69',description:'Equal stationary A,C,G,T frequencies and rates. P_ii(t)=1/4+3/4 exp(-4t/3); P_ij(t)=1/4-1/4 exp(-4t/3); t in substitutions/site.'},
  {id:'portable-elementary-arithmetic',version:'1',description:'Fixed binary64 range reduction and convergent log/exp/expm1 series; exact powers-of-two scaling. No engine-specific native transcendental functions.'}];

function fittedDataset(input:AncestralDataset,result:Jc69BranchFitResult):AncestralDataset {
  return validateAncestralDataset({...input,tree:{...input.tree,newick:result.fittedNewick,
    method:'Fixed-topology JC69 maximum-likelihood branch fit '+JC69_BRANCH_FIT_METHOD.version+'; bounded coordinate maximization; original tree/method and fit evidence retained in the parent analysis. No clock or topology search.'}});
}
async function preparedSource(raw:unknown,progress:(phase:string)=>void):Promise<{
  source:Jc69BranchFitSource;input:AncestralDataset;rootedResultId?:string;unrootedResultId?:string;
}> {
  if(!plain(raw))throw new Error('Branch fitting needs an explicit ancestral dataset or rooted NJ parent.');
  if(raw.kind==='ancestral'){
    keys(raw,['kind','input'],'branch-fit source');
    const input=validateAncestralDataset(raw.input);return {source:{kind:'ancestral',input},input};
  }
  if(raw.kind!=='rooted-nj')throw new Error('Unsupported branch-fit source.');
  keys(raw,['kind','content','license'],'branch-fit source');
  if(typeof raw.content!=='string'||typeof raw.license!=='string')throw new Error('A rooted branch-fit source needs exact record content and an explicit alignment license.');
  const content=raw.content,license=raw.license;
  progress('Replaying the complete original aligned phylogeny and explicit root');
  const prepared=await prepareRootedAncestralDataset(content,license);
  return {source:{kind:'rooted-nj',...prepared.rootedSource},input:prepared.input,
    rootedResultId:prepared.rootedResultId,unrootedResultId:prepared.unrootedResultId};
}
export async function createJc69BranchFitExperiment(raw:Jc69BranchFitSource,settings:unknown={},
  progress:(phase:string)=>void=()=>{}):Promise<Jc69BranchFitExperiment> {
  // Capture options before the first asynchronous parent verification.
  if(!plain(settings))throw new Error('Branch-fit settings must be an object.');
  keys(settings,['startColumn','endColumn','gapPolicy','maxBranchLength','maxIterations','tolerance','positiveStart'],'branch-fit parameter');
  const supplied={...settings};
  const prepared=await preparedSource(raw,progress),result=fitJc69Branches(prepared.input,supplied,progress);
  const input=prepared.input,fittedInput=fittedDataset(input,result);
  const inputs:Parameters<typeof createAnalysisRecord>[0]['inputs']=[{id:'alignmentTree',accession:null,source:input.source.kind,
    description:input.name+'; original homologous alignment and supplied tree',data:analysisJson(input)}];
  if(prepared.source.kind==='rooted-nj')inputs.push({id:'rootedPhylogeny',accession:null,source:input.source.kind,
    description:'Complete freshly verified aligned phylogeny and explicit rooting experiment',data:analysisJson(JSON.parse(prepared.source.content))});
  const limitations=result.warnings;
  const branchFit:AnalysisRecord['fields'][string]=input.source.kind==='demo'
    ?{kind:'demo',label:'Synthetic fixed-topology JC69 branch-length fit',units:'dimensionless',value:analysisJson(result),
      coverage:{available:result.analyzedColumns,total:result.sites.length,unit:'bases'},limitations,
      assumptions:['Explicit synthetic homologous alignment and supplied topology; JC69 with equal independent site rates and a fixed supplied root fraction.']}
    :{kind:'fitted-estimate',label:'Conditional fixed-topology JC69 branch-length fit',units:'dimensionless',value:analysisJson(result),
      coverage:{available:result.analyzedColumns,total:result.sites.length,unit:'bases'},limitations,
      fit:{dataInput:'alignmentTree',objective:'Bounded fixed-topology JC69 log likelihood over every retained homologous alignment column; edge lengths in substitutions/site.',uncertainty:{kind:'not-estimated'}}};
  const fields:AnalysisRecord['fields']={branchFit};
  if(prepared.rootedResultId)fields.lineage={kind:'sequence-score',label:'Verified original phylogeny and supplied root identities',units:'records',
    value:analysisJson({rootedResultId:prepared.rootedResultId,unrootedResultId:prepared.unrootedResultId}),
    coverage:{available:2,total:2,unit:'records'},limitations:[
      'Both original parents are freshly replayed. Rooting evidence and parent region masks remain conditional assumptions; fitting uses its separately declared original-column interval and gap policy.'
    ]};
  progress('Binding original input, fitted branches, numerical diagnostics and full parent lineage');
  const record=await createAnalysisRecord({method:JC69_BRANCH_FIT_METHOD,inputs,
    parameters:analysisJson(result.options) as AnalysisRecord['parameters'],seed:null,references:REFERENCES,fields});
  return {...prepared,fittedInput,result,record};
}

export async function replayJc69BranchFitExperiment(content:string,progress:(phase:string)=>void=()=>{}):Promise<Jc69BranchFitExperiment> {
  const saved=await parseAnalysisRecord(content.replace(/^\uFEFF/,''),{methodId:JC69_BRANCH_FIT_METHOD.id,methodVersion:JC69_BRANCH_FIT_METHOD.version});
  if(saved.inputs.length<1||saved.inputs.length>2||saved.inputs[0].id!=='alignmentTree'
    ||saved.inputs.length===2&&saved.inputs[1].id!=='rootedPhylogeny')throw new Error('Branch-fit replay requires its exact original input and optional rooted phylogeny parent.');
  const input=validateAncestralDataset(saved.inputs[0].data);
  const source:Jc69BranchFitSource=saved.inputs.length===2
    ?{kind:'rooted-nj',content:JSON.stringify(saved.inputs[1].data),license:input.source.license}:{kind:'ancestral',input};
  const experiment=await createJc69BranchFitExperiment(source,saved.parameters,progress);
  if(!same(saved,experiment.record))throw new Error('Fresh JC69 branch-fit evidence differs from the saved experiment.');
  return experiment;
}

function validateExport(experiment:Jc69BranchFitExperiment):void {
  if(!experiment||experiment.record?.method.id!==JC69_BRANCH_FIT_METHOD.id||experiment.record.method.version!==JC69_BRANCH_FIT_METHOD.version
    ||!same(experiment.result,experiment.record.fields.branchFit?.value)
    ||!same(experiment.input,experiment.record.inputs[0]?.data)
    ||!same(experiment.fittedInput,fittedDataset(experiment.input,experiment.result)))
    throw new Error('Export requires the complete accepted branch-fit experiment.');
}
const cell=(value:string|number|null)=>value===null?'':/[\t\n\r"]/.test(String(value))?'"'+String(value).replace(/"/g,'""')+'"':String(value);
export function exportJc69BranchFitTsv(experiment:Jc69BranchFitExperiment):string {
  validateExport(experiment);const result=experiment.result;
  const metadata=[['method',experiment.record.method.id],['method_version',experiment.record.method.version],['result_id',experiment.record.resultId],
    ['alignment_tree_input_sha256',experiment.record.inputs[0].sha256],['branch_units','substitutions/site'],['coordinates','original alignment; 1-based inclusive'],
    ['first_column',result.options.startColumn],['last_column',result.options.endColumn],['gap_policy',result.options.gapPolicy],
    ['retained_columns',result.analyzedColumns],['excluded_columns',result.excludedColumns],['original_log_likelihood',result.originalLogLikelihood],
    ['starting_log_likelihood',result.startingLogLikelihood],['fitted_log_likelihood',result.fittedLogLikelihood],['stop_reason',result.stopReason],
    ['iterations',result.iterations],['maximum_iterations',result.options.maxIterations],['tolerance',result.options.tolerance],
    ['positive_start',result.options.positiveStart],['max_branch_length',result.options.maxBranchLength],
    ['coordinate_updates',result.coordinateUpdates],['likelihood_and_score_evaluations',result.likelihoodEvaluations],['work',result.work],
    ['improvement_from_original',result.improvement],['uncertainty','not-estimated'],['tip_order',JSON.stringify(result.tipOrder)],
    ['root_constraint',JSON.stringify(result.rootConstraint)],['rooted_parent',experiment.rootedResultId??null],['unrooted_parent',experiment.unrootedResultId??null]];
  return metadata.map(([key,value])=>'# '+key+'\t'+cell(value)).join('\n')+'\n'
    +'# section\tedges\n'
    +'edge\tendpoint_a\tendpoint_a_label\tendpoint_b\tendpoint_b_label\trooted_child_nodes\toriginal_length\tstarting_length\tfitted_length\tboundary\tconditionally_flat\n'
    +result.edges.map(edge=>[edge.id,edge.a,edge.aLabel,edge.b,edge.bLabel,edge.rootedChildren.join(','),edge.originalLength,
      edge.startingLength,edge.fittedLength,edge.boundary,edge.flat?'true':'false'].map(cell).join('\t')).join('\n')+'\n'
    +'# section\tconvergence_trace\niteration\tlog_likelihood\timprovement\tmaximum_length_change\n'
    +result.trace.map(row=>[row.iteration,row.logLikelihood,row.improvement,row.maxLengthChange].map(cell).join('\t')).join('\n')+'\n'
    +'# section\tpatterns\npattern_index\tobservation_hex_masks_in_tip_order\tcolumn_weight\toriginal_log_likelihood\tfitted_log_likelihood\n'
    +result.patterns.map((row,index)=>[index,row.observations,row.weight,row.originalLogLikelihood,row.fittedLogLikelihood].map(cell).join('\t')).join('\n')+'\n'
    +'# section\tsites\noriginal_alignment_column\tpattern_index\texclusion\n'
    +result.sites.map(row=>[row.column,row.pattern,row.exclusion].map(cell).join('\t')).join('\n')+'\n'
    +'# section\twarnings\nwarning_index\twarning\n'+result.warnings.map((warning,index)=>[index,warning].map(cell).join('\t')).join('\n')+'\n'
    +'# section\ttrees\nkind\trooted_newick\noriginal\t'+cell(result.originalNewick)+'\nfitted\t'+cell(result.fittedNewick)+'\n';
}

export async function prepareFittedAncestralDataset(content:string,progress:(phase:string)=>void=()=>{}):Promise<PreparedFittedAncestral> {
  progress('Recomputing the complete original input and JC69 branch-length fit');
  const branchFit=await replayJc69BranchFitExperiment(content,progress);
  return {input:branchFit.fittedInput,branchFit,branchFitSource:{content:serializeAnalysisRecord(branchFit.record)},
    branchFitResultId:branchFit.record.resultId,
    ...(branchFit.rootedResultId?{rootedResultId:branchFit.rootedResultId,unrootedResultId:branchFit.unrootedResultId}:{})};
}
export async function createFittedAncestralExperiment(content:string,settings:Partial<AncestralOptions>={},
  progress:(phase:string)=>void=()=>{}):Promise<FittedAncestralExperiment> {
  if(!plain(settings))throw new Error('Fitted ancestral settings must be an object.');
  const supplied=structuredClone(settings),prepared=await prepareFittedAncestralDataset(content,progress);
  const fitOptions=prepared.branchFit.result.options;
  const options=resolveAncestralOptions(parseAncestralFasta(prepared.input.alignment.fasta)[0].sequence.length,
    {startColumn:fitOptions.startColumn,endColumn:fitOptions.endColumn,gapPolicy:fitOptions.gapPolicy,...supplied});
  if(options.substitution!==undefined)throw new Error('Fitted ancestral lineage uses the same one-category JC69 model; an alternative substitution model must be a separate analysis.');
  const result=reconstructJc69AncestorsDeterministic(prepared.input,options,progress);
  result.warnings=result.warnings.filter(warning=>!warning.includes('No branch lengths or parameters are fitted.'));
  result.warnings.push(
    'The complete original homologous alignment, supplied topology/root and bounded JC69 branch fit are retained and recomputed before reconstruction. Original and fitted branches are distinct evidence.',
    'These probabilities condition on the accepted fitted branches; uncertainty in branch estimation, topology, alignment, root placement or model adequacy is not propagated. No additional branch, clock or substitution parameters are fitted during reconstruction.',
    'Fitting and reconstruction have separately recorded original-column intervals and gap policies. Reconstruction defaults to the fit interval/policy; an explicitly changed reconstruction interval does not refit the branches.',
    ...prepared.branchFit.result.warnings.filter(warning=>warning.includes('iteration limit')||warning.includes('floating-point')||warning.includes('Every fitted edge')),
  );
  const parent=prepared.branchFit.record;
  const lineage={branchFitResultId:prepared.branchFitResultId,...(prepared.rootedResultId
    ?{rootedResultId:prepared.rootedResultId,unrootedResultId:prepared.unrootedResultId}:{})};
  const record=await createAnalysisRecord({method:FITTED_ANCESTRAL_METHOD,
    inputs:[{id:'branchFit',accession:null,source:prepared.input.source.kind,description:'Complete verified original input, branch-fit evidence and optional rooted phylogeny parents',data:analysisJson(parent)}],
    parameters:analysisJson(options) as AnalysisRecord['parameters'],seed:null,references:REFERENCES,
    fields:{reconstruction:{kind:prepared.input.source.kind==='demo'?'demo':'simulation',label:'Conditional ancestral JC69 states on verified fitted branches',
      units:'records',value:analysisJson(result),coverage:{available:result.analyzedColumns,total:result.sites.length,unit:'bases'},
      assumptions:['Exact original homologous alignment and verified fitted branch parent; one equal-rate JC69 category; supplied root position/fraction; conditional state probabilities with no propagated fit uncertainty.'],limitations:result.warnings},
      lineage:{kind:'sequence-score',label:'Verified branch-fit and original parent identities',units:'records',value:analysisJson(lineage),
        coverage:{available:prepared.rootedResultId?3:1,total:prepared.rootedResultId?3:1,unit:'records'},
        limitations:['Exact replay establishes reproducible computations, not biological homology, a correct topology/root, empirical confidence or a mutation timeline.']}}});
  return {...prepared,result,record};
}
export async function replayFittedAncestralExperiment(content:string,progress:(phase:string)=>void=()=>{}):Promise<FittedAncestralExperiment> {
  const saved=await parseAnalysisRecord(content.replace(/^\uFEFF/,''),{methodId:FITTED_ANCESTRAL_METHOD.id,methodVersion:FITTED_ANCESTRAL_METHOD.version});
  if(saved.inputs.length!==1||saved.inputs[0].id!=='branchFit')throw new Error('Fitted ancestral replay requires the complete original branch-fit parent.');
  const experiment=await createFittedAncestralExperiment(JSON.stringify(saved.inputs[0].data),saved.parameters,progress);
  if(!same(saved,experiment.record))throw new Error('Fresh fitted ancestral evidence differs from the saved experiment.');
  return experiment;
}
