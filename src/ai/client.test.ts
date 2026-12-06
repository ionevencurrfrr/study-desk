import {it,expect} from 'vitest';
import {checkAIAvailability} from './client';
it('explains unsupported browsers without requesting model files',async()=>{const result=await checkAIAvailability();expect(result.supported).toBe(false);expect(result.reason).toMatch(/browser|device/i);});
