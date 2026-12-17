# Interface Web KDO+ (GitHub Pages)

Ce dossier `docs/` contient la version Web statique (HTML/CSS/JS) de **KDO+**, entièrement synchronisée en temps réel avec l'application Android via **Google Sign-In** et **Cloud Firestore**, sans modifier ni perturber le projet Android.

## Mise en ligne en 3 étapes simples

### 1. Enregistrer l'application Web dans Firebase Console
1. Ouvrez la [Console Firebase](https://console.firebase.google.com/) et sélectionnez le projet **`gen-lang-client-0961371989`**.
2. Cliquez sur **Paramètres du projet (⚙️) → Vos applications → Ajouter une application → Web (`</>`)**.
3. Copiez les valeurs `apiKey` et `appId` fournies par Firebase et collez-les dans `docs/firebase-config.js`.

### 2. Autoriser le domaine GitHub Pages dans Firebase Auth
1. Toujours dans la Console Firebase, allez dans **Authentication → Settings → Authorized domains**.
2. Cliquez sur **Add domain** et ajoutez votre domaine GitHub Pages (exemple : `votre-pseudo.github.io`).

### 3. Activer GitHub Pages sur votre dépôt GitHub
1. Poussez votre dépôt sur GitHub (ou utilisez le bouton GitHub d'AI Studio).
2. Sur GitHub, ouvrez **Settings → Pages**.
3. Dans **Build and deployment**, choisissez :
   - **Source** : `Deploy from a branch`
   - **Branch** : `main` (ou `master`) et dossier **`/docs`**
4. Cliquez sur **Save** : votre site est en ligne à l'adresse `https://votre-pseudo.github.io/nom-du-depot/` !
