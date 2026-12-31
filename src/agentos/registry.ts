import { readFileSync } from "node:fs";
import {digest, validText} from "../contracts.ts";
import {agencyDefinition} from "./importer.ts";
export type Definition={
  id:string; version:number; name:string; purpose:string; role:"reviewer"|"repair";
  capabilities:string[]; instruction:string; license:string; parent?:number;
  source:{type:string;url?:string;revision?:string;author?:string;gitBlob?:string;sha256?:string;licenseUrl?:string;licenseGitBlob?:string;licenseSha256?:string;adaptation?:string};
};
export type Profile=Definition&{digest:string};

export function builtins():Profile[]{
  const profiles:Profile[]=JSON.parse(readFileSync(new URL("../../profiles/builtins.json",import.meta.url),"utf8"));
  const agency=agencyDefinition();
  if(profiles[1].digest!==digest(agency))throw Error("Agency adaptation mismatch");
  return profiles.map(verify);
}
function verify(profile:Profile):Profile{
 const {digest:expected,...body}=profile;
 if(digest(body)!==expected)throw Error("Changed profile digest");
 if(!validText(body.instruction,2400))throw Error("Invalid instruction");
 Object.freeze(profile.source);
 Object.freeze(profile.capabilities);
 return Object.freeze(profile);
}
