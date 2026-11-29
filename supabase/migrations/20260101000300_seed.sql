-- ═══════════════════════════════════════════════════════════════
-- MD LABS QUIZ — starter templates
--
-- Templates are public, read-only content. User accounts, quizzes,
-- rooms and results start empty in Supabase mode: nothing is faked.
-- ═══════════════════════════════════════════════════════════════

insert into public.templates (id, title, description, category, icon, questions)
values
(
  'tpl_quick5',
  'Quick 5 — Any Topic',
  'Five flexible multiple-choice rounds. Add your own questions and host in under a minute.',
  'General',
  'zap',
  '[
    {"type":"mcq","prompt":"Your question 1 goes here","time_limit":20,"points":1000,"options":["Answer A","Answer B","Answer C","Answer D"],"correct":0},
    {"type":"mcq","prompt":"Your question 2 goes here","time_limit":20,"points":1000,"options":["Answer A","Answer B","Answer C","Answer D"],"correct":0},
    {"type":"mcq","prompt":"Your question 3 goes here","time_limit":20,"points":1000,"options":["Answer A","Answer B","Answer C","Answer D"],"correct":0},
    {"type":"mcq","prompt":"Your question 4 goes here","time_limit":20,"points":1000,"options":["Answer A","Answer B","Answer C","Answer D"],"correct":0},
    {"type":"mcq","prompt":"Your question 5 goes here","time_limit":20,"points":1000,"options":["Answer A","Answer B","Answer C","Answer D"],"correct":0}
  ]'::jsonb
),
(
  'tpl_team',
  'Team Battle Starter',
  'A six-round team quiz with a mix of multiple choice, true/false and short answers.',
  'General',
  'users',
  '[
    {"type":"mcq","prompt":"Warm-up question","time_limit":20,"points":1000,"options":["A","B","C","D"],"correct":0},
    {"type":"truefalse","prompt":"True or false: teamwork makes the dream work.","time_limit":15,"points":800,"options":["True","False"],"correct":0},
    {"type":"short","prompt":"Type the name of your team","time_limit":25,"points":600,"accepted_answers":["team"]},
    {"type":"mcq","prompt":"Halfway question","time_limit":20,"points":1000,"options":["A","B","C","D"],"correct":1},
    {"type":"truefalse","prompt":"True or false: you can pause the game.","time_limit":15,"points":800,"options":["True","False"],"correct":0},
    {"type":"mcq","prompt":"Final question","time_limit":25,"points":1200,"options":["A","B","C","D"],"correct":2}
  ]'::jsonb
),
(
  'tpl_science',
  'Science Curiosity Lab',
  'A ready-to-edit science set covering space, biology and the scientific method.',
  'Science',
  'target',
  '[
    {"type":"mcq","prompt":"Which planet is closest to the Sun?","time_limit":20,"points":1000,"options":["Mercury","Venus","Earth","Mars"],"correct":0,"explanation":"Mercury orbits closest to the Sun."},
    {"type":"truefalse","prompt":"Water boils at 100°C at sea level.","time_limit":15,"points":800,"options":["True","False"],"correct":0},
    {"type":"short","prompt":"What gas do plants absorb during photosynthesis?","time_limit":25,"points":1000,"accepted_answers":["carbon dioxide","co2"]},
    {"type":"mcq","prompt":"What is the powerhouse of the cell?","time_limit":20,"points":1000,"options":["Nucleus","Mitochondria","Ribosome","Vacuole"],"correct":1}
  ]'::jsonb
)
on conflict (id) do update set
  title = excluded.title,
  description = excluded.description,
  category = excluded.category,
  icon = excluded.icon,
  questions = excluded.questions;
