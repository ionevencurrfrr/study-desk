import {it,expect} from 'vitest';
import {dayKey,saveCheckIn} from './checkins';
it('uses the local calendar date and updates a day instead of counting duplicate visits',()=>{const date=new Date(2026,11,1,23,59);expect(dayKey(date)).toBe('2026-12-01');const first=saveCheckIn([],'Math',15,date);const second=saveCheckIn(first,'Read a chapter',10,date);expect(second).toHaveLength(1);expect(second[0].focus).toBe('Read a chapter');expect(saveCheckIn(second,'Science',5,new Date(2026,11,2,0,1))).toHaveLength(2);});
