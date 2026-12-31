import test from "node:test";
import assert from "node:assert/strict";
import {digest,readIssue,suite,suiteVersion,validate} from "../src/contracts.ts";
import {check,inspect} from "../src/judge.ts";

// Independent implementations over this suite's bounded domains. These
// controls never enter model prompts, selection, repairs or the public score.
const controls:Record<string,string>={
  parking:"let fee=0;for(let t=16;t<=minutes;t+=30) fee+=250;return fee>1800 ? 1800:fee;",
  backoff:"let wait=250; for(let i=0;i<attempt;i++) wait*=2; if(wait>30000) wait=30000; return wait>retryAfter?wait:retryAfter;",
  overtime:"let total=0; for(let i=1;i<=hours;i++)total+=i<=40?20:i<=50?30:40; return total;",
  rotation:"let n=day+offset;while(n<0)n+=7;while(n>=7)n-=7;return n;",
  refund:"if(daysUsed<=0)return price;if(daysUsed>=30)return 0;return price-Math.ceil(price*daysUsed/30);",
  window:"if(open>close)return (minute>=open||minute<close)?1:0; return (minute>=open&&minute<close)?1:0;",
  seats:"let cost=0;for(let n=suspended+3;n<total;n+=5)cost+=1200;return cost;",
  credits:"if(spent>=balance)return grant; if(balance>spent+100)return grant+100; return grant+balance-spent;",
  batches:"let count=0; for(let end=first+skipped+9;end<=last;end+=10)count++;return count;",
  overflow:"for(let count=0;count<=small;count++)if(9*large+count*4>=items)return count;return -1;",
  rollover:"let due=start+term;while(due%7>=5)due++;return due;",
  tariff:"let sum=premium?-800:0;for(let i=101;i<=requests;i++)sum+=i<=500?3:1;return sum>0?sum:0;"
};

test("independent controls agree on every label and every original has a counterexample",async()=>{
  assert.equal(suiteVersion,"integers-v1");
  assert.equal(digest(suite),"2e702a9515e8d2e91a6622a804bdaeb94e074089a29927fc78810251be60b530");
  assert.deepEqual(suite.map(s=>s.id),Object.keys(controls));
  for(const s of suite){
    assert.equal(s.visible.length,3);
    assert.equal(s.audit.length,48);
    const all=[...s.visible,...s.probes,...s.audit];
    assert.equal(new Set(all.map(c=>c.args.join(","))).size,all.length);
    if(["rotation","refund"].includes(s.id))assert(s.audit.some(c=>c.args[1]<0));
    const result=await check(s,controls[s.id],all);
    assert.deepEqual(result,{passed:all.length,count:all.length},s.id);
    const original=await inspect(s,s.original);
    assert.equal(original.visible.passed,3,s.id);
    assert.equal(original.clean,false,s.id);
    assert.equal(typeof original.probes.first?.actual,"number",s.id);
  }
});
