import {projectCadDraft,type CadEditableDraft} from "@scan-design/shared";
import {columnJunctions,detectRooms,validateFloorplan} from "@scan-design/shared/geometry";
import {cadOpeningClearanceIssues} from "@scan-design/shared/scene";

export function repairColumns(draft:CadEditableDraft, previewWidths=false):{next:CadEditableDraft;changes:{id:string;from:number;to:number}[];count:number}|undefined{
 const level=draft.level;
 const options={cadStructures:level.structural};
 const doc=projectCadDraft(draft);
 const planar=doc.levels[0]!;
 const {joins,widths}=columnJunctions(planar,options);
 if(!joins.length)return;
 const changes=previewWidths?widths.filter(w=>!level.openings.some(o=>o.wallId===w.id)):[];
 const walls=level.walls.map(w=>{
 const change=changes.find(c=>c.id===w.id);
 return change?{...w,thicknessMm:change.to}:w;
 });
 const rooms=detectRooms({...planar,walls},options).map(r=>({...r,holes:r.holes??[]}));
 if(!changes.length&&rooms.length===level.rooms.length&&rooms.every(r=>level.rooms.some(old=>old.id===r.id&&Math.abs(old.areaSqMm-r.areaSqMm)<0.01)))return;
 const next={...draft,level:{...level,rooms,walls}};
 if(changes.length){
 const issues=validateFloorplan(projectCadDraft(next),{...options,stage:"review"}).issues;
 if(issues.some(i=>i.severity==="error"&&i.code!=="NO_CEILING_HEIGHT")||cadOpeningClearanceIssues(next.level).length)return repairColumns(draft);
 }
 return {next,changes,count:joins.length};
}
