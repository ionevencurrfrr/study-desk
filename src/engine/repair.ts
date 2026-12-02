import type {StudyData} from '../types';import {extractConcepts} from './concepts';import {isWordPair} from './vocabulary';
export function repairStudyConcepts(data:StudyData):StudyData{
 const concepts=[...data.concepts];const ids=new Set(concepts.map(c=>c.id));let changed=false;
 for(const doc of data.documents){for(const fresh of extractConcepts(doc)){if(ids.has(fresh.id))continue;const same=concepts.findIndex(c=>c.documentId===doc.id&&c.excerpt.trim()===fresh.excerpt.trim());if(same>=0){const old=concepts[same];if(isWordPair(fresh)&&(old.title!==fresh.title||old.definition!==fresh.definition)){concepts[same]={...fresh,id:old.id};changed=true;}continue;}if(concepts.length>=50000)break;concepts.push(fresh);ids.add(fresh.id);changed=true;}}
 return changed?{...data,concepts}:data;
}
