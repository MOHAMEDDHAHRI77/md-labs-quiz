/** Local Development Mode backend facade — mirrors the Supabase adapter shape. */
import * as authLocal from './auth-local.js';
import * as data from './api-local.js';
import { compressImage, fileToAvatar } from './media.js';
import { readDb, resetDb } from './store.js';

export const backend = {
  mode: 'local',
  auth: {
    ...authLocal,
    signInDemo: authLocal.signInDemo,
  },
  quizzes: {
    listPublic: data.listPublicQuizzes,
    listMine: data.listMyQuizzes,
    get: data.getQuiz,
    save: data.saveQuiz,
    delete: data.deleteQuiz,
    setStatus: data.setQuizStatus,
    duplicate: data.duplicateQuiz,
  },
  stats: {
    public: data.publicStats,
    dashboard: data.dashboardData,
    featured: data.featuredQuizzes,
  },
  profile: {
    get: data.getProfile,
  },
  analytics: {
    quiz: data.quizAnalytics,
    user: data.userAnalytics,
  },
  activity: {
    feed: data.activityFeed,
  },
  notifications: {
    list: data.listNotifications,
    unreadCount: data.unreadNotificationCount,
    markRead: data.markNotificationRead,
    markAllRead: data.markAllNotificationsRead,
  },
  templates: {
    list: data.listTemplates,
    createFrom: data.createQuizFromTemplate,
  },
  rooms: {
    create: data.createRoom,
    updateSettings: data.updateRoomSettings,
    getByCode: data.getRoomByCode,
    join: data.joinRoom,
    rejoin: data.rejoinRoom,
    heartbeat: data.heartbeat,
    leave: data.leaveRoom,
    setReady: data.setReady,
    chooseTeam: data.chooseTeam,
    assignTeam: data.assignParticipantTeam,
    createTeam: data.createTeam,
    removeParticipant: data.removeParticipant,
    start: data.startGame,
    pause: data.pauseGame,
    resume: data.resumeGame,
    advance: data.advanceQuestion,
    closeQuestion: data.closeQuestionEarly,
    end: data.endGame,
    state: data.getRoomState,
    submit: data.submitAnswer,
    subscribe: data.subscribeRoom,
  },
  solo: {
    start: data.startSolo,
    advance: data.soloAdvance,
  },
  results: {
    get: data.getSessionResults,
    history: data.listSessionHistory,
  },
  upload: {
    quizImage: (file) => compressImage(file),
    avatar: (file) => fileToAvatar(file),
  },
  dev: {
    storageInfo: data.storageInfo,
    resetLocalData: () => resetDb(),
    outbox: authLocal.getOutbox,
    counts: () => {
      const db = readDb();
      return {
        users: db.users.length,
        quizzes: db.quizzes.length,
        questions: db.questions.length,
        rooms: db.rooms.length,
        sessions: db.sessions.length,
        answers: db.answers.length,
      };
    },
  },
};
