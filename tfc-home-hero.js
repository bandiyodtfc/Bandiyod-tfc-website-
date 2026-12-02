/* TFC Home Page Hero Photo — public read-only display */
import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getDatabase, ref, onValue } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js';
import { firebaseConfig } from './firebase-config.js';
const app = getApps()[0] || initializeApp(firebaseConfig);
const db = getDatabase(app);
const hero = document.querySelector('.hero');
if (hero) {
  onValue(ref(db, 'tfcHomeHero'), snapshot => {
    const data = snapshot.val();
    if (data && typeof data.imageData === 'string' && data.imageData.startsWith('data:image/jpeg;base64,')) {
      hero.style.setProperty('--tfc-home-hero-image', `url("${data.imageData}")`);
    } else {
      hero.style.removeProperty('--tfc-home-hero-image');
    }
  }, error => console.warn('TFC Home Page photo could not load:', error.message));
}
