# HARMONY · Digital Onboarding V2

מערכת עצמאית (Node 22/24 + Fastify + SQLite (node:sqlite) + PyMuPDF) לטופס ההצטרפות, ממשק ניהול, הפקה לחתימה, חתימה, אימות וארכוב.
לא נוגעת ב־WordPress. נתיבים: `/harmony-application/`, `/harmony-admin/`, `/harmony-api/`.

| מסמך | תוכן |
|---|---|
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | התקנה, משתנים, תזמון, עצירת חירום, rollback |
| [docs/GAPS.md](docs/GAPS.md) | מה חסר לפני עלייה לאוויר, מטריצת יכולות PowerDoc |
| [docs/TEST-REPORT.md](docs/TEST-REPORT.md) | תוצאות בדיקות |
| [docs/Form.md](docs/Form.md) | 13 שלבי הטופס ושדותיהם |
| [docs/samples/](docs/samples/) | תצוגות מייל ומסמך לדוגמה — נתוני דמה בלבד |
| [n8n/Harmony-n8n.json](n8n/Harmony-n8n.json) | חלופה לא בשימוש (לא מיובאת). המערכת רצה רק על JetServer עם מתזמן מקומי |

```bash
npm ci && pip install -r requirements.txt
npm run verify                                        # בדיקת מיפוי 218 השדות
node --test --test-concurrency=1 tests/flow.test.ts   # 15 בדיקות מקצה לקצה (קובץ SQLite זמני)
HARMONY_ENV_FILE=/path/outside/repo/.env node src/server.ts
```

ברירת המחדל בטוחה: `dispatch_enabled=false`, מתאמי דמה לדואר, WhatsApp וחתימה, ושום שליחה אמיתית.
מפתחות, מסמכים חתומים ו־PRIVATE_DIR נשמרים מחוץ ל־Git ומחוץ לשורש הציבורי.
