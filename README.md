# Our Memory 💗

**App:** https://hsthst1105-netizen.github.io/Our-memory/  
Open it on your phone → Settings ⚙️ → *Add to home screen*.
Share photos with your partner: tap **Share** (top right), sign in, and join the same space (see below).

Emma와 Hong의 커플 사진관 앱. 사진·영상을 모아 두고 프레임·필터·스티커·한 줄 메모로 꾸며요.

- **Emma 사진관 / Hong 사진관**: 이름은 연필 ✏️ 버튼이나 ⚙️ 설정에서 언제든 바꿀 수 있어요
- **＋ 버튼**: 사진·영상 여러 개 한 번에 추가
- **꾸미기**: 폴라로이드·러블리·필름 프레임, 필터 7종, 스티커(드래그·크기·회전), 메모
- **⬇ 저장**: 꾸민 사진을 한 장의 JPG로 저장
- **D-day**: 설정에서 시작일을 넣으면 D+며칠인지 보여줘요
- 테마 색 5가지, 홈 화면에 추가 가능(PWA)

## 실행

정적 파일이라 아무 웹 서버로나 열면 돼요 (예: `python3 -m http.server`).
사진·영상은 **각 기기 브라우저(IndexedDB)** 에만 저장돼요. 다른 기기와 자동으로 공유되지 않아요.

처음 넣을 사진은 `media/`에 두고 `media/manifest.json`에 적어두면 첫 실행 때 불러와요. 이 폴더는 git에 올라가지 않아요.

## Shared space (Firebase)

Both phones see the same photos, decorations, names and D-day, live.

1. Create a project at https://console.firebase.google.com (Google Analytics: off is fine).
2. **Authentication** → Get started → Sign-in method → enable **Email/Password**.
3. **Firestore Database** → Create database → production mode → **Rules** tab → paste `firestore.rules` → Publish.
4. **Storage** → Get started (needs the Blaze plan; small couple use stays inside the free quota) → **Rules** tab → paste `storage.rules` → Publish.
5. Project settings ⚙️ → *Your apps* → Web `</>` → register → copy the `firebaseConfig` values into `firebase-config.js`.
6. **Authentication → Settings → Authorized domains** → add `hsthst1105-netizen.github.io`.
7. The app is served by GitHub Pages from this branch (repository must be public on a free plan). `firebase.json` + `scripts/build.sh` are kept for an optional move to Firebase Hosting.

In the app tap **Share** (top right) → create an account → **Create our space** → send the code.
Your partner creates their own account and taps **Join** with the code. A space holds at most two people.
