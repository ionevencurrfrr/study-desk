import {requireVerified,isClassMember,classAccess} from './access.mjs';
export function classProgress(store,user,classId){
 const classroom=classAccess(store,user,classId,true);
 const members=store.list('memberships').filter(m=>m.classId===classId&&m.status==='approved').map(m=>store.get('users',m.userId)).filter(u=>u&&u.role==='student'&&isClassMember(store,u,classId));
 const taskIds=new Set(store.list('homework').filter(h=>h.classId===classId).map(h=>h.id));
 const events=store.list('practiceEvents').filter(e=>e.classId===classId);
 const states=store.list('homeworkStates').filter(s=>taskIds.has(s.homeworkId));
 return {class:{id:classroom.id,title:classroom.title},items:members.map(u=>{const attempts=events.filter(e=>e.userId===u.id),work=states.filter(s=>s.userId===u.id);return {userId:u.id,displayName:u.displayName,practiceSessions:attempts.length,questionsTried:attempts.reduce((n,e)=>n+(Number(e.total)||0),0),submitted:work.filter(s=>s.submittedAt).length,awaitingFeedback:work.filter(s=>s.submittedAt&&!s.feedback?.length).length};}),notice:'Class activity only. Private practice, messages and notes are excluded. These counts are not grades, attendance or teacher ratings.'};
}

export function schoolOverview(store,user){
 requireVerified(user,['admin']);
 const classes=store.list('classes').filter(c=>!c.archived),classIds=new Set(classes.map(c=>c.id)),users=store.list('users');
 const memberships=store.list('memberships').filter(m=>m.status==='approved'&&classIds.has(m.classId)&&isClassMember(store,users.find(u=>u.id===m.userId),m.classId));
 const sets=store.list('sets').filter(s=>s.published&&classIds.has(s.classId));
 const assignments=store.list('homework').filter(h=>classIds.has(h.classId));
 const campuses=['rdhs','rdms'].map(id=>{const ids=new Set(classes.filter(c=>c.campus===id).map(c=>c.id));return {id,name:id==='rdhs'?'High school':'Middle school',classes:ids.size,students:new Set(memberships.filter(m=>ids.has(m.classId)).map(m=>m.userId)).size};});
 const teachers=users.filter(u=>u.role==='teacher'&&u.verified).map(t=>{const ids=new Set(classes.filter(c=>c.teacherId===t.id).map(c=>c.id));return {id:t.id,displayName:t.displayName,classes:ids.size,publishedSets:sets.filter(s=>ids.has(s.classId)).length,assignments:assignments.filter(a=>ids.has(a.classId)).length};});
 return {totals:{classes:classes.length,students:new Set(memberships.map(m=>m.userId)).size,teachers:teachers.length,assignments:assignments.length,publishedSets:sets.length},campuses,teachers,notice:'These counts describe activity in this app, not teaching quality, attendance or school grades.'};
}
export function registerSchool(router){router.get('/api/admin/overview',({store,user})=>schoolOverview(store,user));router.get('/api/classes/:id/progress',({store,user,params})=>classProgress(store,user,params.id));}
