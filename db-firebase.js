/* Firestore-backed `db` for running outside Claude Artifacts.
 *
 * books.js asks for storage via `window.claude.use("db")`. Claude Artifacts injects that itself; anywhere else this
 * file provides it, backed by Firebase (compat SDK — its API is exactly the collection()/doc()/onSnapshot() shape
 * books.js already uses, so no translation layer is needed). Access is gated behind Google sign-in; the real
 * enforcement is firestore.rules.
 *
 * It does nothing when running inside Claude, or when firebase-config.js hasn't been filled in.
 */
(function(){
  "use strict";
  if (window.claude && window.claude.use) return;
  if (!window.firebase || !window.FIREBASE_CONFIG) return;

  firebase.initializeApp(window.FIREBASE_CONFIG);
  var auth = firebase.auth();
  var db = firebase.firestore();
  db.settings({ ignoreUndefinedProperties: true });
  try { db.enablePersistence({ synchronizeTabs: true }).catch(function(){ /* multi-tab/unsupported: run online-only */ }); }
  catch(e){ /* older browsers */ }

  function esc(s){
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
      return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
    });
  }

  function gate(html, bindFn){
    var root = document.getElementById("view-root");
    if (!root) return;
    root.innerHTML = '<div class="panel"><div class="empty-state">' + html + '</div></div>';
    if (bindFn) bindFn(root);
  }

  function showSignIn(message){
    gate(
      '<div class="big">Sign in</div>' +
      '<p>' + (message ? esc(message) : 'Sign in with Google to open your books.') + '</p>' +
      '<button class="btn btn-primary" id="gate-signin">Sign in with Google</button>',
      function(root){
        root.querySelector("#gate-signin").addEventListener("click", function(){
          auth.signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(function(err){
            if (err && (err.code === "auth/popup-closed-by-user" || err.code === "auth/cancelled-popup-request")) return;
            if (err && err.code === "auth/popup-blocked"){ auth.signInWithRedirect(new firebase.auth.GoogleAuthProvider()); return; }
            showSignIn("Sign-in failed: " + (err && err.message ? err.message : err));
          });
        });
      }
    );
  }

  function showDenied(user){
    gate(
      '<div class="big">Not authorised</div>' +
      '<p>' + esc(user.email) + ' doesn’t have access to these books. Sign in with the account you set up in <code>firestore.rules</code>.</p>' +
      '<button class="btn" id="gate-signout">Sign out</button>',
      function(root){
        root.querySelector("#gate-signout").addEventListener("click", function(){ auth.signOut().then(function(){ location.reload(); }); });
      }
    );
  }

  // Resolves with the Firestore instance once a signed-in, permitted user is present.
  var ready = new Promise(function(resolve){
    var settled = false;
    auth.onAuthStateChanged(function(user){
      if (settled) return;
      if (!user){ showSignIn(); return; }
      // Probe one read so a wrong account gets a clear message instead of a stream of failed listeners.
      db.doc("bk_settings/app").get().then(function(){
        settled = true; resolve(db);
      }, function(err){
        if (err && err.code === "permission-denied"){ showDenied(user); return; }
        settled = true; resolve(db); // offline or transient: let the app's own listeners surface it
      });
    });
  });

  window.blkAuth = {
    email: function(){ return auth.currentUser ? auth.currentUser.email : null; },
    signOut: function(){ return auth.signOut().then(function(){ location.reload(); }); }
  };

  window.claude = { use: function(){ return ready; } };
})();
