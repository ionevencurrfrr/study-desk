import {createApp} from './core.mjs';
import {registerClassrooms} from './classrooms.mjs';
import {registerStudy} from './study.mjs';
import {registerSocial} from './social.mjs';
import {registerHomework} from './homework.mjs';
import {registerSchool} from './school.mjs';
import {registerTestMarkers} from './test-markers.mjs';
import {registerPush, pushConfiguration} from './push.mjs';
import {registerPersonalSchedule} from './personal-schedule.mjs';
import {registerExtraHelp} from './extra-help.mjs';
import {registerWeeklyPlans} from './weekly-plans.mjs';
import {registerStudyNeeds} from './study-needs.mjs';
import {registerSchoolAdmin} from './school-admin.mjs';

/**
 * Compose the real community app. `options.push` is the single VAPID
 * configuration object shared by the HTTP routes, the capability report and
 * (in server/index.mjs) the daily worker. The routes are always installed as an
 * optional channel; omitting `options.push` reads the documented environment
 * variables, while passing blanks explicitly disables delivery.
 */
export function createCommunityApp(options={}){
  const pushOptions = options.push ?? {};
  return createApp({
    ...options,
    pushInstalled: true,
    pushConfigured: pushConfiguration(pushOptions).configured,
    register: [
      registerClassrooms,
      registerStudy,
      registerSocial,
      registerHomework,
      registerSchool,
      registerTestMarkers,
      registerPersonalSchedule,
      registerExtraHelp,
      registerWeeklyPlans,
      registerStudyNeeds,
      registerSchoolAdmin,
      (router) => registerPush(router, pushOptions),
      ...(options.register ?? [])
    ]
  });
}
