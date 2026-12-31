import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import type {Definition} from "./registry.ts";

const revision="fd23acfd643df79c208da537d94a2ba7afc1fe6a";
const base="https://github.com/msitarzewski/agency-agents/blob/"+revision+"/";
const gitBlob="fb93291f4b94a8d5687aa1cc0d05741c3352dd22";
const licenseGitBlob="3710b176c88358b2848672612f4dd7c1ade9372c";
function sha256(bytes:Buffer){return createHash("sha256").update(bytes).digest("hex")}
function pinned(file:string,id:string){
  const bytes=readFileSync(new URL("../../profiles/agency/"+file,import.meta.url));
  const blob=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
  if(blob!==id)throw Error("Pinned Agency Agents source or license changed");
  return bytes;
}

// Only this exact revision receives a hand-reviewed adaptation. Preserve its
// questions and priorities, but leave the response format to the experiment.
export function agencyDefinition():Definition{
  const markdown=pinned("engineering-code-reviewer.md",gitBlob);
  const license=pinned("LICENSE",licenseGitBlob);
  const text=markdown.toString("utf8");
  const mission=text.split("## 🎯 Your Core Mission")[1].split("## 🔧 Critical Rules")[0];
  const questions=mission.split("\n").filter(s=>/^\d+\./.test(s)).map(s=>s.replaceAll("**","")).join("\n");
  return {
    id:"agency-code-reviewer",version:1,name:"Agency Code Reviewer · adapted",
    purpose:"Apply the Code Reviewer checklist to a single JavaScript function.",
    role:"reviewer",capabilities:["review","code-review"],
    instruction:[
      "You are Code Reviewer. Give a thorough, constructive review. Focus on substantive issues and explain why they matter.",
      questions,
      "Prioritize broken contracts, missing error handling on critical paths, security flaws and data loss. Treat unclear logic, missing tests, unnecessary work and duplication as suggestions. Style preferences alone do not block a change.",
      "Be specific. Explain the highest-priority issue in one review. If intent is unclear, acknowledge uncertainty."
    ].join("\n"),
    license:"MIT",
    source:{type:"agency-agents",url:base+"engineering/engineering-code-reviewer.md",revision,author:"Michael Sitarzewski",
      gitBlob,sha256:sha256(markdown),licenseUrl:base+"LICENSE",licenseGitBlob,licenseSha256:sha256(license),
      adaptation:"Retained the five mission questions. Condensed priorities and communication guidance for a single function. Removed persona history, style commentary and the Markdown review template. The shared JSON schema controls output."}
  };
}
