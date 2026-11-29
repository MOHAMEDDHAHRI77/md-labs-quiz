/**
 * Seed content for local development mode.
 *
 * These are genuine records inside the local database: featured quizzes,
 * creators, questions, templates and the demo account. All statistics shown in
 * the UI are computed from activity records, never hard-coded.
 */
const DAY = 86_400_000;
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString();
const hoursAgo = (n) => new Date(Date.now() - n * 3_600_000).toISOString();

/** Pre-computed PBKDF2-SHA256 hash for the demo password `Demo1234!`. */
export const DEMO_ACCOUNT = {
  email: 'demo@mdlabs.quiz',
  password: 'Demo1234!',
  salt: '07f8cf498eef2d2c7f3a961d5a9a45aa',
  hash: '445c45eea62779cf59f2b52eea68fb217deabf3099e44c1858875968565e81b2',
};

const CATEGORIES = [
  'Geography',
  'Science',
  'Technology',
  'Sports',
  'Entertainment',
  'Mathematics',
  'Art & Design',
  'Languages',
];

export const CATEGORY_LIST = CATEGORIES;

function question(quizId, index, type, prompt, config = {}) {
  const id = `${quizId}_q${index + 1}`;
  const correctIndexes = Array.isArray(config.correct)
    ? config.correct
    : [config.correct ?? 0];
  const options = (config.options || []).map((text, i) => ({
    id: `${id}_o${i + 1}`,
    text,
    is_correct: correctIndexes.includes(i),
  }));
  return {
    id,
    quiz_id: quizId,
    type,
    prompt,
    image_url: config.image || '',
    time_limit: config.time ?? 20,
    points: config.points ?? 1000,
    position: index,
    options,
    accepted_answers: config.accepted || [],
    explanation: config.explanation || '',
    created_at: daysAgo(30),
  };
}

/** Seven verified-content questions from the AIDS awareness source sheet. */
export const AIDS_QUIZ_ID = 'quiz_aids_ar';
export const AIDS_TEMPLATE_ID = 'tpl_aids_ar';

const VERIFY_NOTE =
  'مفتاح مقترح من صورة المسح؛ يجب على المضيف مراجعة الاختيارات الدوّارة قبل بدء الغرفة.';

const aidsQuestions = [
  {
    type: 'mcq',
    prompt: 'طرق انتقال فيروس SIDA (الجواب الصحيح)',
    options: [
      'عن طريق الاتصال الجنسي غير المحمي مع الشريك غير المصاب.',
      'عن طريق المصافحة.',
      'الاحتكاك مع الإفرازات الجنسية أو الدم خلال العلاقة الجنسية.',
      'عن طريق التشارك في الحقن خلال تعاطي المخدرات.',
    ],
    correct: [0, 2, 3],
  },
  {
    type: 'mcq',
    prompt: 'انتقال فيروس SIDA من الأم إلى الجنين (الجواب الصحيح)',
    options: ['خلال آخر فترة الحمل.', 'خلال الولادة.', 'عند الرضاعة.'],
    correct: [0, 1, 2],
  },
  {
    type: 'mcq',
    prompt: 'لا يمكن انتقال فيروس SIDA عن طريق (الجواب الخطأ)',
    options: [
      'التقبيل والعناق.',
      'البعوض.',
      'عبر برك السباحة واستعمال الحمامات ودورات المياه.',
      'الدم الملوث.',
    ],
    correct: [3],
  },
  {
    type: 'mcq',
    prompt: 'الحالة الوبائية بتونس (الجواب الصحيح)',
    options: ['يفوق 1%.', '1/10.', 'أقل من 0.1%.'],
    correct: [2],
  },
  {
    type: 'mcq',
    prompt: 'هل يوجد في تونس مراكز للكشف والتحليل عن فيروس SIDA؟ (الجواب الصحيح)',
    options: ['موجودة ومجانية.', 'موجودة بمقابل.', 'غير موجودة في بعض الجهات.'],
    correct: [0],
  },
  {
    type: 'mcq',
    prompt: 'هل التحليل عن SIDA (الجواب الصحيح)',
    options: ['تطوعي.', 'يتطلب إعطاء هوية.'],
    correct: [0],
  },
  {
    type: 'mcq',
    prompt: 'الوقاية من انتقال SIDA عن طريق (الجواب الصحيح)',
    options: [
      'تعدد العلاقات الجنسية غير المحمية.',
      'استعمال الواقي الذكري خلال العلاقة الجنسية.',
      'استعمال الحقن ذات الاستعمال الوحيد.',
      'الاكتفاء بشريك واحد وفيّ.',
    ],
    correct: [1, 2, 3],
  },
].map((item) => ({ ...item, time: 20, points: 1000, explanation: VERIFY_NOTE }));

export function buildSeed(db) {
  const quiz = (data) => ({
    visibility: 'public',
    status: 'published',
    settings: {
      mode: 'individual',
      team_count: 2,
      auto_advance: true,
      show_leaderboard: true,
      allow_late_join: true,
      default_time_limit: 20,
    },
    created_at: daysAgo(30),
    updated_at: daysAgo(30),
    published_at: daysAgo(30),
    ...data,
  });

  db.users.push(
    {
      id: 'usr_demo',
      email: DEMO_ACCOUNT.email,
      display_name: 'MD Labs Demo',
      bio: 'Building brighter quizzes, one question at a time. This demo account is ready to explore the builder, host tools and analytics.',
      avatar_url: 'assets/avatars/demo.svg',
      role: 'creator',
      theme_preference: 'system',
      email_verified: true,
      password_salt: DEMO_ACCOUNT.salt,
      password_hash: DEMO_ACCOUNT.hash,
      is_demo: true,
      created_at: daysAgo(120),
    },
    {
      id: 'usr_amara',
      email: 'amara@mdlabs.quiz',
      display_name: 'Amara Okafor',
      bio: 'Science communicator. I turn curious questions into unforgettable game nights.',
      avatar_url: 'assets/avatars/amara.svg',
      role: 'creator',
      theme_preference: 'light',
      email_verified: true,
      password_hash: null,
      password_salt: null,
      is_demo: true,
      created_at: daysAgo(96),
    },
    {
      id: 'usr_leo',
      email: 'leo@mdlabs.quiz',
      display_name: 'Leo Martins',
      bio: 'Sports trivia host and weekend five-a-side philosopher.',
      avatar_url: 'assets/avatars/leo.svg',
      role: 'creator',
      theme_preference: 'dark',
      email_verified: true,
      password_hash: null,
      password_salt: null,
      is_demo: true,
      created_at: daysAgo(74),
    }
  );

  const quizzes = [
    quiz({
      id: 'quiz_geo',
      owner_id: 'usr_demo',
      title: 'World Geography Sprint',
      description:
        'Capitals, continents and curious corners of the map. A fast six-round sprint for anyone who keeps a globe on their desk.',
      category: 'Geography',
      cover_image: 'assets/covers/geography.svg',
      created_at: daysAgo(6),
      updated_at: daysAgo(2),
      published_at: daysAgo(5),
    }),
    quiz({
      id: 'quiz_space',
      owner_id: 'usr_amara',
      title: 'Space & Planets Lab',
      description:
        'Launch into the solar system with six questions about planets, gravity and the tiny blue dot we call home.',
      category: 'Science',
      cover_image: 'assets/covers/space.svg',
      created_at: daysAgo(11),
      updated_at: daysAgo(3),
      published_at: daysAgo(10),
    }),
    quiz({
      id: 'quiz_js',
      owner_id: 'usr_demo',
      title: 'JavaScript Fundamentals',
      description:
        'From strict equality to array methods — a friendly warm-up for your next front-end interview or code review.',
      category: 'Technology',
      cover_image: 'assets/covers/code.svg',
      created_at: daysAgo(9),
      updated_at: daysAgo(1),
      published_at: daysAgo(8),
      settings: {
        mode: 'team',
        team_count: 2,
        auto_advance: true,
        show_leaderboard: true,
        allow_late_join: true,
        default_time_limit: 25,
      },
    }),
    quiz({
      id: 'quiz_football',
      owner_id: 'usr_leo',
      title: 'Football Legends Trivia',
      description:
        'World Cups, wonder goals and the laws of the beautiful game. Bring your team — this one belongs in extra time.',
      category: 'Sports',
      cover_image: 'assets/covers/football.svg',
      created_at: daysAgo(4),
      updated_at: daysAgo(1),
      published_at: daysAgo(3),
      settings: {
        mode: 'team',
        team_count: 3,
        auto_advance: true,
        show_leaderboard: true,
        allow_late_join: true,
        default_time_limit: 20,
      },
    }),
    quiz({
      id: 'quiz_movies',
      owner_id: 'usr_amara',
      title: 'Movie Quotes Challenge',
      description:
        'Six lines, six films. Finish the quote, name the movie, and find out who has been quoting films at dinner.',
      category: 'Entertainment',
      cover_image: 'assets/covers/movies.svg',
      created_at: daysAgo(15),
      updated_at: daysAgo(7),
      published_at: daysAgo(14),
    }),
    quiz({
      id: 'quiz_math',
      owner_id: 'usr_demo',
      title: 'Math Mind Benders',
      description:
        'Numbers without the nap. Percentages, primes and a little geometry to keep your brain awake.',
      category: 'Mathematics',
      cover_image: 'assets/covers/math.svg',
      created_at: daysAgo(2),
      updated_at: hoursAgo(10),
      published_at: daysAgo(1),
    }),
    quiz({
      id: 'quiz_draft',
      owner_id: 'usr_demo',
      title: 'Product Design Basics',
      description: 'A draft quiz about design principles. Work in progress — not visible in Explore.',
      category: 'Art & Design',
      cover_image: 'assets/covers/design.svg',
      visibility: 'private',
      status: 'draft',
      created_at: daysAgo(1),
      updated_at: hoursAgo(5),
      published_at: null,
    }),
    quiz({
      id: AIDS_QUIZ_ID,
      owner_id: 'usr_demo',
      title: 'تحدي التوعية بمرض SIDA',
      description:
        'سبعة أسئلة عربية حول طرق الانتقال والوقاية، مع إجابات متعددة الاختيار. المفاتيح مقترحة من صورة المسح وتحتاج مراجعة المضيف قبل البدء.',
      category: 'Science',
      cover_image: 'assets/covers/space.svg',
      lang: 'ar',
      settings: {
        mode: 'individual',
        team_count: 2,
        auto_advance: false,
        manual_progression: true,
        show_leaderboard: true,
        allow_late_join: true,
        default_time_limit: 20,
      },
      created_at: daysAgo(2),
      updated_at: hoursAgo(6),
      published_at: daysAgo(2),
    }),
  ];
  db.quizzes.push(...quizzes);

  const questions = [];
  const add = (...items) => questions.push(...items);

  add(
    question('quiz_geo', 0, 'mcq', 'What is the capital city of Australia?', {
      options: ['Sydney', 'Melbourne', 'Canberra', 'Perth'],
      correct: 2,
      time: 20,
      explanation: 'Canberra was purpose-built as the capital in 1913, between Sydney and Melbourne.',
    }),
    question('quiz_geo', 1, 'truefalse', 'The Amazon River carries more water than any other river on Earth.', {
      options: ['True', 'False'],
      correct: 0,
      explanation: 'The Amazon carries roughly 20% of the world’s river water flow into the ocean.',
    }),
    question('quiz_geo', 2, 'image', 'Which continent is highlighted in orange?', {
      options: ['Africa', 'Europe', 'Asia', 'South America'],
      correct: 2,
      image: 'assets/questions/world-map.svg',
      time: 25,
      explanation: 'Asia is the largest continent, covering about 30% of Earth’s land area.',
    }),
    question('quiz_geo', 3, 'short', 'What is the capital city of Japan?', {
      accepted: ['tokyo'],
      time: 20,
      explanation: 'Tokyo became Japan’s capital in 1868, replacing Kyoto.',
    }),
    question('quiz_geo', 4, 'mcq', 'Which is the largest ocean on Earth?', {
      options: ['Atlantic Ocean', 'Indian Ocean', 'Southern Ocean', 'Pacific Ocean'],
      correct: 3,
      time: 18,
      explanation: 'The Pacific Ocean covers more than 30% of the planet’s surface.',
    }),
    question('quiz_geo', 5, 'mcq', 'Which country is known as the Land of the Rising Sun?', {
      options: ['Thailand', 'Japan', 'South Korea', 'Vietnam'],
      correct: 1,
      time: 15,
      explanation: 'Japan’s name, Nihon, literally means “origin of the sun”.',
    }),

    question('quiz_space', 0, 'mcq', 'Which planet is known as the Red Planet?', {
      options: ['Venus', 'Mars', 'Jupiter', 'Mercury'],
      correct: 1,
      time: 15,
      explanation: 'Iron oxide dust gives Mars its rusty red colour.',
    }),
    question('quiz_space', 1, 'truefalse', 'The Sun is a star.', {
      options: ['True', 'False'],
      correct: 0,
      explanation: 'The Sun is a G-type main-sequence star at the centre of our solar system.',
    }),
    question('quiz_space', 2, 'image', 'Which planet is illustrated with its famous ring system?', {
      options: ['Neptune', 'Uranus', 'Saturn', 'Jupiter'],
      correct: 2,
      image: 'assets/questions/solar-system.svg',
      time: 25,
      explanation: 'Saturn’s rings are made mostly of ice and rock particles.',
    }),
    question('quiz_space', 3, 'short', 'What force keeps the planets in orbit around the Sun?', {
      accepted: ['gravity', 'gravitation', 'the force of gravity'],
      time: 20,
      explanation: 'Gravity is the attractive force between masses; the Sun’s gravity holds the solar system together.',
    }),
    question('quiz_space', 4, 'mcq', 'Which is the largest planet in our solar system?', {
      options: ['Earth', 'Saturn', 'Neptune', 'Jupiter'],
      correct: 3,
      time: 15,
      explanation: 'Jupiter is so large that more than 1,300 Earths could fit inside it.',
    }),
    question('quiz_space', 5, 'mcq', 'What is Earth’s only natural satellite?', {
      options: ['The Moon', 'Titan', 'Europa', 'Phobos'],
      correct: 0,
      time: 15,
      explanation: 'The Moon orbits Earth at an average distance of about 384,400 km.',
    }),

    question('quiz_js', 0, 'mcq', 'Which operator checks both value and type without coercion?', {
      options: ['==', '=', '===', '!='],
      correct: 2,
      time: 20,
      explanation: '`===` is strict equality: it compares values without converting types.',
    }),
    question('quiz_js', 1, 'truefalse', 'A variable declared with `const` cannot be reassigned.', {
      options: ['True', 'False'],
      correct: 0,
      time: 20,
      explanation: '`const` bindings cannot be reassigned, although object contents can still be mutated.',
    }),
    question('quiz_js', 2, 'short', 'Which keyword declares a block-scoped variable that can be reassigned?', {
      accepted: ['let'],
      time: 20,
      explanation: '`let` is block-scoped and reassignable; `const` is block-scoped but not reassignable.',
    }),
    question('quiz_js', 3, 'image', 'What does this snippet log to the console?', {
      options: ['"string"', '"object"', '"null"', '"undefined"'],
      correct: 1,
      image: 'assets/questions/code-snippet.svg',
      time: 30,
      points: 1200,
      explanation: '`typeof null` famously returns "object" — a long-standing quirk in JavaScript.',
    }),
    question('quiz_js', 4, 'mcq', 'Which array method adds an item to the end of an array?', {
      options: ['shift()', 'unshift()', 'push()', 'pop()'],
      correct: 2,
      time: 20,
      explanation: '`push()` appends to the end and returns the new length.',
    }),
    question('quiz_js', 5, 'mcq', 'Which keyword exports a binding from an ES module?', {
      options: ['exports', 'module', 'export', 'public'],
      correct: 2,
      time: 18,
      explanation: 'ES modules use `export` / `import`; `module.exports` belongs to CommonJS.',
    }),

    question('quiz_football', 0, 'mcq', 'How many players from each team start on the pitch?', {
      options: ['9', '10', '11', '12'],
      correct: 2,
      time: 15,
      explanation: 'Each team fields 11 players, including the goalkeeper.',
    }),
    question('quiz_football', 1, 'truefalse', 'A hat-trick means a player scored three goals in one match.', {
      options: ['True', 'False'],
      correct: 0,
      time: 15,
      explanation: 'Three goals by one player in a single match is a hat-trick.',
    }),
    question('quiz_football', 2, 'image', 'What is the shaded area in front of the goal called?', {
      options: ['Penalty area', 'Centre circle', 'Corner arc', 'Technical area'],
      correct: 0,
      image: 'assets/questions/football-pitch.svg',
      time: 25,
      explanation: 'The penalty area is the large box around the goal; fouls inside can lead to a penalty kick.',
    }),
    question('quiz_football', 3, 'short', 'Which country won the 2022 FIFA World Cup?', {
      accepted: ['argentina'],
      time: 20,
      explanation: 'Argentina beat France on penalties after a 3–3 final in Qatar.',
    }),
    question('quiz_football', 4, 'mcq', 'How long is a standard football match, excluding stoppage time?', {
      options: ['60 minutes', '80 minutes', '90 minutes', '100 minutes'],
      correct: 2,
      time: 15,
      explanation: 'Two halves of 45 minutes make a 90-minute match.',
    }),
    question('quiz_football', 5, 'mcq', 'What does a red card mean?', {
      options: ['A warning', 'The player is sent off', 'A substitution', 'A penalty kick'],
      correct: 1,
      time: 15,
      explanation: 'A red card dismisses the player for the rest of the match.',
    }),

    question('quiz_movies', 0, 'mcq', '“May the Force be with you” is from which film franchise?', {
      options: ['Star Trek', 'Star Wars', 'Dune', 'The Matrix'],
      correct: 1,
      time: 15,
      explanation: 'The line appears across the Star Wars saga, first spoken in A New Hope (1977).',
    }),
    question('quiz_movies', 1, 'truefalse', '“Here’s looking at you, kid” is a line from Casablanca.', {
      options: ['True', 'False'],
      correct: 0,
      time: 18,
      explanation: 'Humphrey Bogart’s Rick says it to Ilsa in Casablanca (1942).',
    }),
    question('quiz_movies', 2, 'short', 'Who directed the 1975 film Jaws?', {
      accepted: ['steven spielberg', 'spielberg', 'steve spielberg'],
      time: 25,
      explanation: 'Steven Spielberg directed Jaws, widely considered the first summer blockbuster.',
    }),
    question('quiz_movies', 3, 'mcq', '“Why so serious?” is a line from which film?', {
      options: ['Joker', 'The Dark Knight', 'Batman Begins', 'Suicide Squad'],
      correct: 1,
      time: 18,
      explanation: 'The Joker, played by Heath Ledger, delivers the line in The Dark Knight (2008).',
    }),
    question('quiz_movies', 4, 'mcq', 'Which studio created Toy Story?', {
      options: ['DreamWorks', 'Pixar', 'Illumination', 'Studio Ghibli'],
      correct: 1,
      time: 15,
      explanation: 'Pixar released Toy Story in 1995 as the first fully computer-animated feature film.',
    }),
    question('quiz_movies', 5, 'truefalse', 'The Matrix was released in 1999.', {
      options: ['True', 'False'],
      correct: 0,
      time: 15,
      explanation: 'The Wachowskis’ The Matrix hit cinemas in March 1999.',
    }),

    question('quiz_math', 0, 'mcq', 'What is 12 × 8?', {
      options: ['86', '92', '96', '108'],
      correct: 2,
      time: 15,
      explanation: '12 × 8 = 96.',
    }),
    question('quiz_math', 1, 'truefalse', 'Zero is an even number.', {
      options: ['True', 'False'],
      correct: 0,
      time: 15,
      explanation: 'Zero is divisible by 2 with no remainder, so it is even.',
    }),
    question('quiz_math', 2, 'short', 'What is 15% of 200?', {
      accepted: ['30', 'thirty'],
      time: 20,
      explanation: '15% of 200 = 0.15 × 200 = 30.',
    }),
    question('quiz_math', 3, 'mcq', 'Which value is π rounded to two decimal places?', {
      options: ['3.12', '3.14', '3.16', '3.41'],
      correct: 1,
      time: 18,
      explanation: 'π ≈ 3.14159, which rounds to 3.14.',
    }),
    question('quiz_math', 4, 'image', 'The interior angles of a triangle always add up to…', {
      options: ['90°', '180°', '270°', '360°'],
      correct: 1,
      image: 'assets/questions/triangle.svg',
      time: 20,
      explanation: 'The three interior angles of any planar triangle sum to 180°.',
    }),
    question('quiz_math', 5, 'mcq', 'What is the next prime number after 7?', {
      options: ['8', '9', '10', '11'],
      correct: 3,
      time: 18,
      explanation: '11 is the next prime after 7 — 8, 9 and 10 are composite.',
    }),

    question('quiz_draft', 0, 'mcq', 'Which principle suggests related items should be grouped together?', {
      options: ['Proximity', 'Randomness', 'Symmetry', 'Contrast'],
      correct: 0,
      time: 20,
      explanation: 'The Gestalt principle of proximity: close items are perceived as related.',
    }),
    question('quiz_draft', 1, 'truefalse', 'Contrast helps make interactive elements easier to spot.', {
      options: ['True', 'False'],
      correct: 0,
      time: 20,
      explanation: 'Strong contrast improves hierarchy and accessibility.',
    })
  );
  aidsQuestions.forEach((item, index) => {
    questions.push(question(AIDS_QUIZ_ID, index, item.type, item.prompt, item));
  });
  db.questions.push(...questions);

  db.templates.push(
    {
      id: 'tpl_quick5',
      title: 'Quick 5 — Any Topic',
      description: 'Five flexible multiple-choice rounds. Add your own questions and host in under a minute.',
      category: 'General',
      icon: 'zap',
      questions: Array.from({ length: 5 }, (_, i) => ({
        type: 'mcq',
        prompt: `Your question ${i + 1} goes here`,
        time_limit: 20,
        points: 1000,
        options: ['Answer A', 'Answer B', 'Answer C', 'Answer D'],
        correct: 0,
      })),
    },
    {
      id: 'tpl_team',
      title: 'Team Battle Starter',
      description: 'A six-round team quiz with a mix of multiple choice, true/false and short answers.',
      category: 'General',
      icon: 'users',
      questions: [
        { type: 'mcq', prompt: 'Warm-up question', time_limit: 20, points: 1000, options: ['A', 'B', 'C', 'D'], correct: 0 },
        { type: 'truefalse', prompt: 'True or false: teamwork makes the dream work.', time_limit: 15, points: 800, options: ['True', 'False'], correct: 0 },
        { type: 'short', prompt: 'Type the name of your team', time_limit: 25, points: 600, accepted_answers: ['team'] },
        { type: 'mcq', prompt: 'Halfway question', time_limit: 20, points: 1000, options: ['A', 'B', 'C', 'D'], correct: 1 },
        { type: 'truefalse', prompt: 'True or false: you can pause the game.', time_limit: 15, points: 800, options: ['True', 'False'], correct: 0 },
        { type: 'mcq', prompt: 'Final question', time_limit: 25, points: 1200, options: ['A', 'B', 'C', 'D'], correct: 2 },
      ],
    },
    {
      id: 'tpl_science',
      title: 'Science Curiosity Lab',
      description: 'A ready-to-edit science set covering space, biology and the scientific method.',
      category: 'Science',
      icon: 'target',
      questions: [
        { type: 'mcq', prompt: 'Which planet is closest to the Sun?', time_limit: 20, points: 1000, options: ['Mercury', 'Venus', 'Earth', 'Mars'], correct: 0, explanation: 'Mercury orbits closest to the Sun.' },
        { type: 'truefalse', prompt: 'Water boils at 100°C at sea level.', time_limit: 15, points: 800, options: ['True', 'False'], correct: 0 },
        { type: 'short', prompt: 'What gas do plants absorb during photosynthesis?', time_limit: 25, points: 1000, accepted_answers: ['carbon dioxide', 'co2'] },
        { type: 'mcq', prompt: 'What is the powerhouse of the cell?', time_limit: 20, points: 1000, options: ['Nucleus', 'Mitochondria', 'Ribosome', 'Vacuole'], correct: 1 },
      ],
    },
    {
      id: AIDS_TEMPLATE_ID,
      title: 'تحدي التوعية بمرض SIDA',
      description:
        'سبعة أسئلة عربية بالإجابات الصحيحة المتعددة. راجع المفاتيح المقترحة قبل بدء الغرفة مباشرة.',
      category: 'Science',
      icon: 'shield',
      lang: 'ar',
      questions: aidsQuestions.map((item) => ({
        type: item.type,
        prompt: item.prompt,
        time_limit: item.time,
        points: item.points,
        options: item.options,
        correct: item.correct,
        explanation: item.explanation,
      })),
    }
  );

  db.activity.push(
    {
      id: 'act_seed_1',
      user_id: 'usr_demo',
      type: 'quiz_published',
      message: 'Published “Math Mind Benders”',
      entity_id: 'quiz_math',
      created_at: daysAgo(1),
    },
    {
      id: 'act_seed_2',
      user_id: 'usr_demo',
      type: 'quiz_updated',
      message: 'Updated “JavaScript Fundamentals”',
      entity_id: 'quiz_js',
      created_at: daysAgo(1),
    },
    {
      id: 'act_seed_3',
      user_id: 'usr_demo',
      type: 'quiz_published',
      message: 'Published “World Geography Sprint”',
      entity_id: 'quiz_geo',
      created_at: daysAgo(5),
    }
  );

  return db;
}
