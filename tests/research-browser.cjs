const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { chromium } = require('@playwright/test');
const { loadTs } = require('../scripts/test-studio.cjs');
const { parseBenchmark } = loadTs('lib/research/artifacts.ts');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const benchmark = parseBenchmark(read('tests/fixtures/story-quality-deterministic-benchmark.json'), read('docs/research/story-quality-pilot/results/case-level-results.json'), read('docs/research/story-quality-pilot/results/benchmark-metrics.json'));
const artifact = {title:'Mock pilot', evidenceType:'mock',dataset:'Synthetic',protocol:'Demonstration',evaluatedAt:'2026-01-01',experimentId:'mock',source:'Fixture',groups:[],matrices:[],charts:[],examples:[],limitations:['Not empirical']};
async function main() {
  const output = await esbuild.build({stdin:{resolveDir:process.cwd(),sourcefile:'research-harness.tsx',loader:'tsx',contents:`import React from 'react'; import {createRoot} from 'react-dom/client'; import {BenchmarkMetrics,ArtifactDisplay} from './components/research/research-ui'; import {CaseExplorer} from './components/research/case-explorer'; import {ResearchNav} from './components/research/research-nav'; createRoot(document.getElementById('root')!).render(<div className="research-layout"><div className="research-shell"><ResearchNav/><main><BenchmarkMetrics benchmark={${JSON.stringify(benchmark)}}/><CaseExplorer cases={${JSON.stringify(benchmark.rows)}}/><ArtifactDisplay artifact={${JSON.stringify(artifact)}}/></main></div></div>);`},bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',tsconfig:path.resolve('tsconfig.json'),plugins:[{name:'mock-next',setup(build){build.onResolve({filter:/^next\/(link|navigation)$/}, args=>({path:args.path,namespace:'mock-next'}));build.onLoad({filter:/.*/,namespace:'mock-next'},args=>({contents:args.path==='next/link' ? `import React from 'react'; export default function Link({href,children,...props}) {return <a href={href} {...props}>{children}</a>}` : `export function usePathname(){return '/research/story-quality'}`,loader:'jsx',resolveDir:process.cwd()}));}}]});
  const css=fs.readFileSync('app/research/research.css','utf8');
  const server=http.createServer((req,res)=>{ if(req.url==='/app.js'){res.writeHead(200,{'content-type':'text/javascript'});res.end(output.outputFiles[0].text);} else {res.writeHead(200,{'content-type':'text/html'});res.end(`<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font-family:Arial}${css}</style><div id="root"></div><script src="/app.js"></script>`);} });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.getByRole('heading',{name:'Explore the benchmark cases'}).waitFor();
    assert.equal(await page.getByText('40 of 40 cases').count(),1);
    assert.equal(await page.getByRole('link',{name:'Story quality'}).getAttribute('aria-current'),'page');
    assert.equal(await page.getByRole('link',{name:'Experimental results'}).getAttribute('href'),'/research/results');
    assert.equal(await page.getByText(/Mock pipeline/).count(),1);
    assert.equal(await page.getByText('True positive').locator('..').innerText().then(s=>s.includes('23')),true);
    await page.getByLabel('Search cases').fill(benchmark.rows[0].id);
    assert.equal(await page.getByText('1 of 40 cases').count(),1);
    await page.locator('.research-case summary').click();
    assert.equal(await page.getByText('Structured scene inputs').isVisible(),true);
    await page.getByLabel('Search cases').fill('');
    await page.getByLabel('Expected label').selectOption('insufficient');
    assert.equal(await page.getByText('2 of 40 cases').count(),1);
    for (const width of [390, 768, 1024, 1440]) {
      await page.setViewportSize({width,height:844});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),true,`page must not overflow at ${width}px`);
    }
    console.log('Research dashboard browser checks passed at 390, 768, 1024 and 1440px.');
  } finally { if(browser) await browser.close(); await new Promise(resolve=>server.close(resolve)); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
