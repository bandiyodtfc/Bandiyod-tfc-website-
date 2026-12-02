/* TFC Admin — change the Home Page main photo */
import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { getDatabase, ref, get, onValue, set, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js';
import { firebaseConfig } from './firebase-config.js';
const app = getApps()[0] || initializeApp(firebaseConfig);
const auth = getAuth(app), db = getDatabase(app), provider = new GoogleAuthProvider();
const $ = id => document.getElementById(id);
const panel = $('homeHeroPanel'), form = $('homeHeroForm'), picker = $('homeHeroPhoto');
let adminReady = false, busy = false, selected = null, previewUrl = null;
function status(message, error=false) { const el=$('homeHeroStatus'); el.textContent=message; el.style.background=error?'#fff1ee':'#eef7ee'; el.style.color=error?'#9b3020':'#214e29'; }
function setBusy(value) { busy=value; $('homeHeroSave').disabled=value; $('homeHeroReset').disabled=value; $('homeHeroSave').textContent=value?'സേവ് ചെയ്യുന്നു…':'Home Page Photo Save ചെയ്യുക'; }
function preview(file) { if(previewUrl) URL.revokeObjectURL(previewUrl); previewUrl=file?URL.createObjectURL(file):null; const img=$('homeHeroPreview'); img.hidden=!previewUrl; if(previewUrl) img.src=previewUrl; else img.removeAttribute('src'); }
async function compress(file) {
  if(!file || !file.type.startsWith('image/')) throw Error('ഒരു ഫോട്ടോ തിരഞ്ഞെടുക്കുക.');
  if(file.size>12*1024*1024) throw Error('12 MB-ൽ താഴെയുള്ള ഫോട്ടോ തിരഞ്ഞെടുക്കുക.');
  const url=URL.createObjectURL(file), img=new Image();
  try {
    await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('ഫോട്ടോ തുറക്കാനായില്ല.'));img.src=url;});
    if(img.naturalWidth<300 || img.naturalHeight<180) throw Error('കുറഞ്ഞത് 300 × 180 പിക്സൽ ഫോട്ടോ വേണം.');
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{alpha:false});
    if(!ctx) throw Error('ചിത്രം തയ്യാറാക്കാൻ കഴിഞ്ഞില്ല.');
    for(const side of [1800,1600,1450,1300,1150,1000,900,800]) {
      const ratio=Math.min(1,side/Math.max(img.naturalWidth,img.naturalHeight));
      canvas.width=Math.round(img.naturalWidth*ratio);canvas.height=Math.round(img.naturalHeight*ratio);
      ctx.fillStyle='#10191b';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
      for(const quality of [.84,.78,.72,.66,.60,.54]) { const data=canvas.toDataURL('image/jpeg',quality); if(data.length<=390000) return data; }
    }
    throw Error('ഫോട്ടോയുടെ വലുപ്പം കുറച്ച് മറ്റൊന്ന് തിരഞ്ഞെടുക്കുക.');
  } finally { URL.revokeObjectURL(url); }
}
picker.addEventListener('change',()=>{selected=picker.files?.[0]||null;preview(selected);status(selected?'ഫോട്ടോ തയ്യാറാണ്. Save അമർത്തുക.':'ഫോട്ടോ തിരഞ്ഞെടുക്കുക.');});
form.addEventListener('submit',async e=>{e.preventDefault();if(!adminReady||busy)return;if(!selected)return status('ആദ്യം പുതിയ ഫോട്ടോ തിരഞ്ഞെടുക്കുക.',true);setBusy(true);status('ഫോട്ടോ കംപ്രസ് ചെയ്ത് സുരക്ഷിതമായി സേവ് ചെയ്യുന്നു…');try{const imageData=await compress(selected);await set(ref(db,'tfcHomeHero'),{imageData,updatedAt:serverTimestamp(),updatedBy:auth.currentUser.uid});form.reset();selected=null;preview(null);status('✅ Home Page Photo വിജയകരമായി മാറ്റി. വെബ്സൈറ്റ് Refresh ചെയ്താൽ പുതിയ ഫോട്ടോ കാണാം.');}catch(err){status('സേവ് ചെയ്യാനായില്ല: '+err.message,true);}finally{setBusy(false);}});
$('homeHeroReset').addEventListener('click',async()=>{if(!adminReady||busy)return;if(!confirm('Home Page-ലെ മാറ്റിയ ഫോട്ടോ നീക്കി പഴയ ഡിഫോൾട്ട് ഫോട്ടോ തിരികെ വെക്കണോ?'))return;setBusy(true);try{await set(ref(db,'tfcHomeHero'),null);form.reset();selected=null;preview(null);status('പഴയ ഡിഫോൾട്ട് ഫോട്ടോ തിരികെ വെച്ചു.');}catch(err){status('മാറ്റാനായില്ല: '+err.message,true);}finally{setBusy(false);}});
getRedirectResult(auth).catch(err=>status('Login പിശക്: '+err.message,true));
onAuthStateChanged(auth,async user=>{adminReady=false;panel.hidden=true;if(!user)return;try{const snap=await get(ref(db,'admins/'+user.uid));if(snap.val()!==true)return;adminReady=true;panel.hidden=false;onValue(ref(db,'tfcHomeHero'),s=>{const d=s.val();if(d?.imageData){const img=$('homeHeroPreview');if(!selected){img.src=d.imageData;img.hidden=false;}}});status('Admin സ്ഥിരീകരിച്ചു. ഇവിടെനിന്ന് Home Page Photo മാറ്റാം.');}catch(err){status('Admin പരിശോധിക്കാനായില്ല: '+err.message,true);}});
