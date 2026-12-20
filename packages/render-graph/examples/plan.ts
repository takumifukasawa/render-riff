/**
 * Standalone @render-riff/render-graph example (no GPU, no Electron): builds the stage-4a graph,
 * prints each view's pass plan and validation issues, then the graph JSON (the data stage 5 E3
 * will draw).
 *
 * Run: npm run example -w @render-riff/render-graph
 */
import { buildStage4aGraph, views } from './stage4a';
import { graphToJSON, validateGraph } from '../src/graph';

const g = buildStage4aGraph();
for (const v of views) {
  const json = graphToJSON(g, [v]).views[0]!;
  console.log(
    `${v.name} ${json.renderSize.width}x${json.renderSize.height}: ${json.passes.join(' -> ')}`,
  );
}
const issues = validateGraph(g, views);
for (const w of issues.warnings) console.log(`warning: ${w}`);
for (const e of issues.errors) console.log(`error: ${e}`);
console.log(JSON.stringify(graphToJSON(g, views), null, 2));
