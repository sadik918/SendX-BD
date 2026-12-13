export interface AppFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
  firestoreDatabaseId: string;
}

export const firebaseConfig: AppFirebaseConfig = {
  apiKey: 'AIzaSyCS_JSoOqH9hJ0FB_itd_1GlsvPaZauw4c',
  authDomain: 'sendxbd.firebaseapp.com',
  projectId: 'sendxbd',
  storageBucket: 'sendxbd.firebasestorage.app',
  messagingSenderId: '323613703920',
  appId: '1:323613703920:web:1017879f28b47c7d338c35',
  measurementId: 'G-N8C2PM13SZ',
  firestoreDatabaseId: '(default)',
};

export default firebaseConfig;
