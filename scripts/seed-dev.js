import { demo } from '../seed.js';

const { users, ...records } = demo;
const state = {
  ...records,
  calendarTokens: {},
  followups: [
    ...records.followups,
    { id:'demo-completed', member:'robert', owner:'daniel', reason:'Pastoral check-in',
      due:'2026-11-15', status:'Complete', completedOn:'2026-11-15' },
  ],
  interactions: [
    { id:'demo-conversation', member:'robert', author:'daniel', followupId:'demo-completed',
      date:'2026-11-15', type:'Visit', note:'Checked in after service.', nextAction:'Call next week.' },
  ],
};
const sqlText = JSON.stringify(state).replaceAll("'", "''");
process.stdout.write(`BEGIN;
SET LOCAL standard_conforming_strings = on;
INSERT INTO gpc_production.gpc_app_mode (id, production) VALUES (1, 1) ON CONFLICT (id) DO NOTHING;
INSERT INTO gpc_production.gpc_data (id, version, state)
VALUES (1, 0, '${sqlText}') ON CONFLICT (id) DO NOTHING;
COMMIT;
`);
