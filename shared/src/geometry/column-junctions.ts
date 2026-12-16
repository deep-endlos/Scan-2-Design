import type {Level,Point} from "../contracts/floorplan.js";
import type {GeometryOptions} from "../contracts/geometry.js";
import {along,bounds,cross,distance,dot,EPSILON,lineParameters,strictlyInside,subtract,unit} from "./math.js";
import {structureOutline} from "./structural.js";
import {readWallSegments,snapTolerance} from "./wall-graph.js";

// Extend only the room graph. Wall solids end at column faces and opening
// offsets stay relative to their original host, including reversed walls.
export function columnJunctions(level:Level, options?:GeometryOptions){
 const columns=(options?.cadStructures ?? level.structural).filter(s=>s.kind==="column"&&s.status==="confirmed");
 if(!columns.length)return {level,joins:[],widths:[]};
 const walls=readWallSegments(level);
 const degree=new Map<string,number>();
 for(const {a,b} of walls) for(const p of [a,b]) degree.set(p.id,(degree.get(p.id)??0)+1);
 const moves=new Map<string,Point>();
 const ambiguous=new Set<string>();
 const widths:{id:string;from:number;to:number}[]=[];
 const joins:{id:string;point:Point;ends:string[]}[]=[];
 const tol=Math.min(10,snapTolerance(options));
 for(const column of columns){
 const range="vertical" in column?column.vertical:column.elevation;
 if(!("bottomMm" in range)||("vertical" in column && (column.vertical.status==="unknown"||column.vertical.datum!=="level_floor"))||range.bottomMm>0||range.topMm<(level.ceilingHeightMm??1))continue;
 if(column.geometry.shape==="polygon"&&column.geometry.holes.length)continue;
 const ring=structureOutline(column);
 const {minX,minY,maxX,maxY}=bounds(ring);
 if(maxX-minX>1200||maxY-minY>1200||ring.length>32)continue;
 // Convexity guarantees the entire continuation remains inside the footprint.
 const turns=ring.map((p,i)=>cross(subtract(ring[(i+1)%ring.length]!,p),subtract(ring[(i+2)%ring.length]!,p)));
 if(turns.some(x=>x>EPSILON)&&turns.some(x=>x< -EPSILON))continue;
 const touches=(p:Point)=>p.x>=minX-tol&&p.x<=maxX+tol&&p.y>=minY-tol&&p.y<=maxY+tol&&(strictlyInside(p,ring)||ring.some((a,i)=>{
 const b=ring[(i+1)%ring.length]!,u=unit(a,b);
 return distance(p,along(a,u,Math.max(0,Math.min(distance(a,b),dot(subtract(p,a),u)))))<=tol+EPSILON;
 }));
 const ends=walls.flatMap(({a,b})=>[[a,b],[b,a]] as const).flatMap(([p,q])=>degree.get(p.id)===1&&touches(p)&&!touches(q)?[{p,u:unit(q,p)}]:[]);
 if(!ends.length||ends.length>4)continue;
 const targets:Point[]=[];
 for(const {p,u} of ends){
 for(const {a,b} of walls){
 if(a===p||b===p)continue;
 const hit=lineParameters(p,u,a,unit(a,b));
 if(!hit||hit.t<=EPSILON)continue;
 const target=along(p,u,hit.t);
 if(!strictlyInside(target,ring))continue;
 const outside=hit.s<0?a:hit.s>distance(a,b)?b:null;
 if(outside&&!ends.some(e=>e.p===outside))continue;
 targets.push(target);
 }
 }
 if(!targets.length&&ends.length===2){
 const [a,b]=[ends[0]!,ends[1]!];
 const delta=subtract(b.p,a.p);
 if(dot(a.u,b.u)<-0.999999&&Math.abs(cross(delta,a.u))<EPSILON&&dot(delta,a.u)>0)
 targets.push(along(a.p,a.u,distance(a.p,b.p)/2));
 }
 const point=targets[0];
 if(!point||!strictlyInside(point,ring)||targets.some(t=>distance(point,t)>EPSILON)||
 ends.some(({p,u})=>dot(subtract(point,p),u)<=0||Math.abs(cross(subtract(point,p),u))>EPSILON))continue;
 for(const {p} of ends){
 if(moves.has(p.id))ambiguous.add(p.id);
 moves.set(p.id,point);
 }
 joins.push({id:column.id,point,ends:ends.map(e=>e.p.id)});
 }
 const valid=joins.filter(j=>!j.ends.some(id=>ambiguous.has(id)));
 const resolved=new Set(valid.flatMap(j=>j.ends));
 // A short infill within a column can inherit the width of two
 // matching collinear neighbours. Never resize the actual wall silently.
 for(const {point} of valid){
 for(const {a,b,wall} of walls){
 if(distance(a,b)>450||distance(a,b)<EPSILON||Math.abs(distance(a,point)+distance(point,b)-distance(a,b))>EPSILON)continue;
 const neighbors=[a,b].map(p=>walls.filter(w=>w.wall!==wall&&(w.a===p||w.b===p)&&Math.abs(cross(unit(a,b),unit(w.a,w.b)))<EPSILON));
 const width=neighbors[0]?.[0]?.thicknessMm;
 if(width&&neighbors.every(ns=>ns.length===1&&ns[0]?.thicknessMm===width)&&width!==wall.thicknessMm)
 widths.push({id:wall.id,from:wall.thicknessMm,to:width});
 }
 }
 return {level:resolved.size?{...level,nodes:level.nodes.map(n=>resolved.has(n.id)?{...n,...moves.get(n.id)}:n)}:level,joins:valid,widths};
}
