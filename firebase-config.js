/* Firebase web-app config.
 *
 * Paste the object from: Firebase console → Project settings → Your apps → Web app → "SDK setup and configuration" (Config).
 * These values only identify the project — they are not secrets. Access is enforced by sign-in + firestore.rules.
 *
 * While this is null, Blk Books uses browser-only test storage on localhost (db-local.js) and shows a
 * "Storage isn’t available" banner anywhere else outside Claude.
 */
window.FIREBASE_CONFIG = null;

/* Example shape:
window.FIREBASE_CONFIG = {
  apiKey: "...",
  authDomain: "your-project.firebaseapp.com",
  projectId: "your-project",
  storageBucket: "your-project.firebasestorage.app",
  messagingSenderId: "...",
  appId: "..."
};
*/
