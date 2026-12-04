import {createApp} from './core.mjs';
import {registerClassrooms} from './classrooms.mjs';
import {registerStudy} from './study.mjs';
import {registerSocial} from './social.mjs';
import {registerHomework} from './homework.mjs';
import {registerSchool} from './school.mjs';
import {registerTestMarkers} from './test-markers.mjs';
export function createCommunityApp(options={}){return createApp({...options,register:[registerClassrooms,registerStudy,registerSocial,registerHomework,registerSchool,registerTestMarkers,...(options.register??[])]});}
