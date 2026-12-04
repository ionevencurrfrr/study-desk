function deny(status,message){throw Object.assign(new Error(message),{status});}
export function requireVerified(user,roles){if(!user?.verified||!roles.includes(user.role))deny(403,'This action needs an approved account with the right role.');return user;}
export function isClassMember(store,user,classId){
 const classroom=store.get('classes',classId);
 if(!user||!classroom||classroom.archived)return false;
 if(user.verified&&user.role==='admin')return true;
 if(user.verified&&user.role==='teacher'&&classroom.teacherId===user.id)return true;
 if(user.role!=='student'||!user.verified||classroom.campus!==user.campus)return false;
 return store.list('memberships').some(m=>m.classId===classId&&m.userId===user.id&&m.status==='approved');
}
export function classAccess(store,user,classId,teacherOnly=false){
 const classroom=store.get('classes',classId);if(!classroom)deny(404,'Class not found.');
 const staff=user?.verified&&(user.role==='admin'||(user.role==='teacher'&&classroom.teacherId===user.id));
 if(teacherOnly?!staff:(!staff&&!isClassMember(store,user,classId)))deny(403,'You do not have access to this class.');
 return classroom;
}
export function isApprovedStudent(store,user){return Boolean(user?.role==='student'&&user.verified&&store.list('memberships').some(m=>m.userId===user.id&&m.status==='approved'&&isClassMember(store,user,m.classId)));}
export function linkedChild(store,parent,childId){return Boolean(parent?.role==='parent'&&parent.verified&&store.list('familyLinks').some(l=>l.parentId===parent.id&&l.childId===childId&&l.status==='approved'));}
