import {GraduationCap, Presentation, Users, School, ArrowUpRight} from 'lucide-react';
import {useBrand} from '../brand/brand';

export type EntranceRole = 'student' | 'teacher' | 'parent' | 'school';

const ROLES: {key: EntranceRole; label: string; note: string; Icon: typeof Users}[] = [
  {key: 'student', label: 'Student', note: 'Study with your classmates.', Icon: GraduationCap},
  {key: 'teacher', label: 'Teacher', note: 'Share material. Help your class.', Icon: Presentation},
  {key: 'parent', label: 'Parent', note: 'Study with and support your child.', Icon: Users},
  {key: 'school', label: 'School', note: 'Support your school community.', Icon: School}
];

/**
 * Approved four-choice entrance (designs 01/16). Choosing a role is
 * navigation into the matching sign-up path — never authorization. Staff
 * and family access still need approval after an account exists.
 */
export function Entrance({onChoose, onSignIn}: {onChoose: (role: EntranceRole) => void; onSignIn: () => void}) {
  const brand = useBrand();
  return (
    <section className="entrance" aria-labelledby="entrance-title">
      <p className="community-eyebrow entrance-eyebrow">{brand.schoolName ? 'YOUR SCHOOL. YOUR PEOPLE.' : 'YOUR CLASS. YOUR PEOPLE.'}</p>
      <h2 id="entrance-title" className="entrance-title">How are you joining?</h2>
      <p className="entrance-lede">Choose your space. These four choices are navigation—not sign-in and not permission.</p>
      <div className="entrance-roles">
        {ROLES.map(({key, label, note, Icon}) => (
          <button key={key} type="button" className={`entrance-role${key === 'student' ? ' entrance-role--primary' : ''}`} onClick={() => onChoose(key)}>
            <span className="entrance-role-icon" aria-hidden="true"><Icon size={24} /></span>
            <span className="entrance-role-copy"><strong>{label}</strong><small>{note}</small></span>
            <ArrowUpRight className="entrance-role-arrow" size={18} aria-hidden="true" />
          </button>
        ))}
      </div>
      <p className="entrance-signin">Already have an account? <button type="button" className="entrance-signin-link" onClick={onSignIn}>Sign in</button></p>
      <p className="entrance-footnote">Staff and family access require approval. Choosing a role is navigation, not authorization.</p>
    </section>
  );
}
