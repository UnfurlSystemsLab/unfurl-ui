import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
// Integration harness: requires a real local Docker worker with scoped functional-proof service routes and the local Catalog image.
const tenant=process.env.UNFURL_K8S_TEST_TENANT ?? 'tenant-functional-proof';
const assembly=process.env.UNFURL_K8S_TEST_ASSEMBLY ?? 'functional-testing-proof';
const environment='functional-proof';
const base=process.env.UNFURL_UI_URL ?? 'http://localhost:5173';
const api=process.env.UNFURL_FABRIC_URL ?? 'http://localhost:7878';
const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-software-rasterizer']});
const page=await browser.newPage({viewport:{width:1500,height:1100}});page.setDefaultTimeout(25000);
page.on('pageerror',error=>console.error('UI error:',error.message));
/** Waits for this exact accepted operation; history from an earlier run cannot satisfy the assertion. */
async function terminal(id){
 for(let attempt=0;attempt<80;attempt++){
  const response=await fetch(`${api}/studio/tenants/${tenant}/deployment-environments/${environment}/deployments`,{headers:{'X-Unfurl-Tenant':tenant}});
  const history=await response.json(); const operation=history.find(item=>item.id===id);
  if(operation&&['SUCCEEDED','FAILED','UNKNOWN'].includes(operation.status)){
   assert.equal(operation.status,'SUCCEEDED',JSON.stringify(operation));
   console.log(operation.action,operation.status,JSON.stringify(operation.observations));
   return operation;
  }
  await page.waitForTimeout(3000);
 }
 throw Error('Lifecycle operation did not terminate within its bounded test budget');
}
/** Submits through the actual UI, including the destructive-action confirmation, then observes the exact durable result. */
async function action(name, confirmation){
 const response=page.waitForResponse(r=>r.url().endsWith('/deployment-actions')&&r.request().method()==='POST');
 await page.getByRole('button',{name,exact:true}).click();
 if(confirmation)await page.getByRole('button',{name:confirmation,exact:true}).click();
 const accepted=await response;assert.equal(accepted.status(),202,await accepted.text());
 const result=await terminal((await accepted.json()).id);
 await page.getByRole('button',{name:'Refresh deployment status',exact:true}).click();
 await page.waitForTimeout(500);
 return result;
}
try{
 if(!process.argv.includes('--existing')){
  await page.goto(`${base}/components/fabric-studio/catalog`);
  await page.getByLabel('Tenant ID for catalog queries').fill(tenant);
  await page.getByLabel('Add component artifacts',{exact:true}).setInputFiles(resolve('../unfurl-api-catalog/api-catalog-server/target/unfurl-api-catalog.jar'));
  await page.getByRole('button',{name:'Verify Component Claims',exact:true}).click();
  await page.getByText('claim status: claims verified',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Save Catalog',exact:true}).click();
 }
 await page.goto(`${base}/components/fabric-studio/workspace?tenantId=${tenant}&assemblyId=${assembly}&policy=all-shapes`);
 await page.getByRole('button',{name:'2D',exact:true}).click();
 await page.getByLabel('Tenant',{exact:true}).fill(tenant);await page.getByLabel('Assembly',{exact:true}).fill(assembly);
 await page.getByRole('button',{name:'Apply workspace scope',exact:true}).click();
 if(!process.argv.includes('--existing')){
  await page.getByRole('tab',{name:'Flow & Composition',exact:true}).click();
  await page.getByRole('button',{name:'New Draft',exact:true}).click();
  await page.getByRole('button',{name:'Add all (1)',exact:true}).click();
  await page.getByText('Added 1 of 1 component.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Compile & Sign',exact:true}).click();
  await page.getByRole('button',{name:'Refresh signing setup',exact:true}).waitFor();
  if(await page.getByRole('button',{name:'Generate signing key',exact:true}).count()) await page.getByRole('button',{name:'Generate signing key',exact:true}).click();
  await page.waitForTimeout(500);
  if(await page.getByRole('button',{name:'Trust this public key',exact:true}).count()) await page.getByRole('button',{name:'Trust this public key',exact:true}).click();
  await page.getByText('Public key approved for verification and emit.',{exact:true}).waitFor();
  await page.getByLabel('Request signed compile',{exact:true}).check();
  await page.getByRole('button',{name:'Compile & Validate',exact:true}).click();
  await page.getByText('SIGNED',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Verify Current Compile',exact:true}).click();
  await page.getByText('verified',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Close',exact:true}).click();
 }
 await page.getByRole('tab',{name:'Substrate & Topology',exact:true}).click();
 if(!process.argv.includes('--existing')){
  await page.getByRole('button',{name:'Manage environments',exact:true}).click();
  const existing=page.getByRole('list',{name:'Environments',exact:true}).getByRole('listitem').filter({hasText:environment});
  const editing=await existing.count()>0;
  if(editing)await existing.getByRole('button',{name:'Edit',exact:true}).click();
  else await page.getByRole('button',{name:'New environment',exact:true}).click();
  if(!editing) await page.getByLabel('Name',{exact:true}).fill(environment);await page.getByLabel('Kind',{exact:true}).fill('local-compose');
  await page.getByLabel('Execution worker ID',{exact:true}).fill('local-docker');
  await page.getByLabel('Service runtime settings (JSON)',{exact:true}).fill(JSON.stringify({'api-catalog':{image:'unfurl-api-catalog:kubernetes-proof',publishedPorts:{8090:18090}}}));
  await page.getByLabel('Image pull policy: never, missing or always',{exact:true}).fill('never');
  await page.getByRole('button',{name:editing?'Save environment':'Create environment',exact:true}).click();
  await page.getByText(new RegExp(`Saved ${environment} at revision [0-9]+`)).waitFor();
  await page.getByRole('button',{name:'Close environments',exact:true}).click();
 }
 await page.getByRole('region',{name:'Deployment environment',exact:true}).getByRole('combobox').selectOption(environment);
 const submitted=page.waitForResponse(r=>r.url().endsWith('/deployments')&&r.request().method()==='POST');
 await page.getByRole('button',{name:'Deploy to environment',exact:true}).click();
 const accepted=await submitted;assert.equal(accepted.status(),202,await accepted.text());
 const applied=await terminal((await accepted.json()).id);assert.match(applied.observations['test.baseline'],/^[a-f0-9]{64}$/);
 await page.getByRole('button',{name:'Refresh deployment status',exact:true}).click();
 const tests=page.getByRole('region',{name:'Functional tests',exact:true});
 await tests.getByLabel('Test service',{exact:true}).selectOption('api-catalog');
 await tests.getByLabel('Case name',{exact:true}).fill('OpenAPI document');
 await tests.getByLabel('Request path',{exact:true}).fill('/openapi.json');
 await tests.getByLabel('Response JSON pointer',{exact:true}).fill('/openapi');
 await tests.getByLabel('Expected JSON value',{exact:true}).fill('"3.1.0"');
 await tests.getByLabel('Response header name',{exact:true}).fill('Content-Type');
 await tests.getByLabel('Expected header value',{exact:true}).fill('application/json;charset=utf-8');
 await tests.getByRole('button',{name:'Add test case',exact:true}).click();
 await tests.getByLabel('I understand these requests may modify application data.',{exact:true}).check();
 const runReply=page.waitForResponse(r=>r.url().endsWith('/functional-tests')&&r.request().method()==='POST');
 await tests.getByRole('button',{name:'Run functional tests',exact:true}).click();
 const run=await runReply; assert.equal(run.status(),202,await run.text()); const passed=await terminal((await run.json()).id);
 assert.equal(passed.action,'FUNCTIONAL_TEST');assert.equal(passed.observations.outcome,'PASSED');assert.match(passed.observations['case.OpenAPI document'],/^PASSED/);
 await tests.getByRole('button',{name:'Refresh test results',exact:true}).click();
 await tests.getByText('Functional SUCCEEDED',{exact:true}).last().waitFor();
 await page.screenshot({path:'target/functional-testing-passed.png'});
 const editor=tests.getByLabel('Functional test suite (JSON)',{exact:true});
 const suite=JSON.parse(await editor.inputValue());suite.cases[0].assertions[0].expected='418';await editor.fill(JSON.stringify(suite,null,2));
 const failReply=page.waitForResponse(r=>r.url().endsWith('/functional-tests')&&r.request().method()==='POST');
 await tests.getByRole('button',{name:'Run functional tests',exact:true}).click();
 const fail=await failReply;assert.equal(fail.status(),202,await fail.text());const failId=(await fail.json()).id;
 let failed;
 for(let i=0;i<40;i++){
  const history=await (await fetch(`${api}/studio/tenants/${tenant}/deployment-environments/${environment}/deployments`)).json();
  failed=history.find(item=>item.id===failId);if(['FAILED','SUCCEEDED','UNKNOWN'].includes(failed?.status))break;await page.waitForTimeout(500);
 }
 assert.equal(failed?.status,'FAILED',JSON.stringify(failed));assert.equal(failed.observations.outcome,'FAILED');assert.match(failed.observations['case.OpenAPI document'],/STATUS assertion/);
 await tests.getByRole('button',{name:'Refresh test results',exact:true}).click();await tests.getByText('Functional FAILED',{exact:true}).last().waitFor();
 await page.screenshot({path:'target/functional-testing-failed.png'});
 console.log('Real UI functional testing passed: signed deployed API, JSON/header/status assertions and an intentional assertion failure; deployment='+applied.id+'; runs='+passed.id+','+failId);
}catch(error){console.error(error.stack);await page.screenshot({path:'target/functional-testing-error.png'});console.error((await page.locator('body').innerText()).slice(-5500));process.exitCode=1;}
finally{await browser.close();}
