import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
// Integration harness: requires an installed Kubernetes worker, explicit namespace RBAC and a loaded real Catalog image.
const tenant=process.env.UNFURL_K8S_TEST_TENANT ?? 'tenant-kubernetes-proof';
const assembly=process.env.UNFURL_K8S_TEST_ASSEMBLY ?? 'kubernetes-lifecycle-proof';
const environment='kubernetes-proof';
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
  if(await page.getByRole('button',{name:'Generate signing key',exact:true}).count()) await page.getByRole('button',{name:'Generate signing key',exact:true}).click();
  if(await page.getByRole('button',{name:'Trust this public key',exact:true}).count()) await page.getByRole('button',{name:'Trust this public key',exact:true}).click();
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
  if(!editing) await page.getByLabel('Name',{exact:true}).fill(environment);await page.getByLabel('Kind',{exact:true}).fill('k8s');
  await page.getByLabel('Execution worker ID',{exact:true}).fill('local-kubernetes');
  await page.getByLabel('Kubernetes context (or set endpoint)',{exact:true}).fill('proof');
  await page.getByLabel('Kubernetes namespace (required)',{exact:true}).fill('unfurl-lifecycle-proof');
  await page.getByLabel('Kubeconfig path on execution host',{exact:true}).fill('/opt/unfurl/worker/credentials/kubernetes/kubeconfig');
  await page.getByLabel('Image pull policy: Always, IfNotPresent or Never',{exact:true}).fill('Never');
  if(!(await page.getByLabel('Options key 1',{exact:true}).count())) await page.getByRole('group',{name:'Options',exact:true}).getByRole('button',{name:'Add',exact:true}).click();
  await page.getByLabel('Options key 1',{exact:true}).fill('image.com-unfurl-catalog-api-catalog-server-0-1-0');
  await page.getByLabel('Options value 1',{exact:true}).fill('unfurl-api-catalog:kubernetes-proof');
  await page.getByRole('button',{name:editing?'Save environment':'Create environment',exact:true}).click();
  await page.getByText(new RegExp(`Saved ${environment} at revision [0-9]+`)).waitFor();
  await page.getByRole('button',{name:'Close environments',exact:true}).click();
 }
 await page.getByRole('region',{name:'Deployment environment',exact:true}).getByRole('combobox').selectOption(environment);
 const submitted=page.waitForResponse(r=>r.url().endsWith('/deployments')&&r.request().method()==='POST');
 await page.getByRole('button',{name:'Deploy to environment',exact:true}).click();
 const accepted=await submitted;assert.equal(accepted.status(),202,await accepted.text());
 const applied=await terminal((await accepted.json()).id);assert.equal(applied.observations['deployment/api-catalog'],'ready');
 await page.getByRole('button',{name:'Refresh deployment status',exact:true}).click();
 const inspected=await action('Inspect live resources');assert.equal(inspected.observations['deployment/api-catalog'],'ready');
 await action('Validate deployment');
 const stopped=await action('Stop deployment','Confirm stop');assert.equal(stopped.observations['deployment/api-catalog'],'stopped');
 const resumed=await action('Resume deployment');assert.equal(resumed.observations['deployment/api-catalog'],'ready');
 const removed=await action('Remove deployment','Confirm removal');assert.equal(removed.observations['deployment/api-catalog'],'missing');
 console.log('Real Kubernetes UI lifecycle verification passed');
}catch(error){console.error(error.stack);await page.screenshot({path:'target/kubernetes-lifecycle-error.png'});console.error((await page.locator('body').innerText()).slice(-5500));process.exitCode=1;}
finally{await browser.close();}
