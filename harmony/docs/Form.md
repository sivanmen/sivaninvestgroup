# HARMONY V2 · מפרט הטופס (13 שלבים)

> נוצר מתוך `GET /harmony-api/form-schema` (גרסת תוכן `harmony-v5:d0fbd5210e32:form-13`). שחזור של Form.md, כי קובץ האפיון המקורי לא צורף.

חובה = נדרש בהגשה. אין אימות קוד למייל ולנייד בטופס. ברירות מחדל: מדינת הבנק ישראל; ארבע שאלות FATCA "לא"; תושבות מס ראשונה ישראל ומספר המס = תעודת הזהות שהוזנה (ניתן לשינוי); איש ציבור בכיר "לא".

שדות ה־PDF שלא מופיעים בטופס הלקוח: חתימת המשקיע ותאריך החתימה (ברירת המחדל: יום השליחה לחתימה, מודפס במסמך בהפקה; ניתן לשנות ל"יום השלמת החתימה" במסך החיבורים), מספר הבקשה ותאריך האישור (ממולאים אוטומטית), חתימת המורשה וחותמת (בהפקה), ותנאים מסחריים (ריבית, תקופה, דמי ניהול, מועד מימוש, משלימים המנהל). בשלב האחרון מוצגים הפרויקט, תאריך ההגשה והסבר על החתימה. שדות של המנהל (תנאים מסחריים) אף פעם לא חובה בהגשה. שדה מותנה שאינו חל נמחק מהפלט.

## 1. פרטים ליצירת קשר · Your contact details

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `first_name` | שם פרטי | First name | text | ✓ |  |
| `last_name` | שם משפחה | Last name | text | ✓ |  |
| `mobile` | נייד וקידומת מדינה | Mobile with country code | phone | ✓ |  |
| `email` | דוא״ל | Email | email | ✓ |  |
| `wa_opt_in` | הסכמה לקבלת הודעות WhatsApp | WhatsApp opt-in | process |  |  |

> השלב הראשון נשמר מיד כטיוטה מוצפנת, כדי שלא יאבדו הפרטים של מי שלא סיים. כל מעבר שלב מעדכן את הטיוטה, והמנהל רואה אותה ברשימה "טפסים שהתחילו ולא נשלחו" עם השלב שאליו הגיע הלקוח. בהגשה הטיוטה נסגרת. טיוטה שלא עודכנה 60 יום נמחקת. יצירת הטיוטה וההגשה מוגנות ב־reCAPTCHA v3.

## 2. בחירת מסלול · Choose a track

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `project` | פרויקט | Project | enum:projects | ✓ |  |
| `track` | מסלול נבחר | Selected track | enum:track | ✓ |  |
| `amount` | סכום כולל באירו (€) | Total amount in EUR (€) | eur | ✓ |  |

## 3. פרטים אישיים · Personal details

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `full_name` | שם מלא בתעודה | Full legal name | text | ✓ |  |
| `id_number` | תעודת זהות | National ID | digits_text | ✓ |  |
| `birth_date` | תאריך לידה | Date of birth | date | ✓ |  |
| `gender` | מין | Sex | enum:gender | ✓ |  |
| `marital_status` | מצב משפחתי | Marital status | enum:marital | ✓ |  |

## 4. לידה, אזרחות ועיסוק · Birth, citizenship and occupation

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `birth_place` | עיר ומדינת לידה | City and country of birth | text | ✓ |  |
| `citizenships` | אזרחויות | Citizenships | countries | ✓ |  |
| `occupation` | עיסוק | Occupation | text | ✓ |  |

## 5. כתובת מגורים · Residential address

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `street` | רחוב ומספר בית | Street and number | text | ✓ |  |
| `entrance` | כניסה | Entrance | text |  |  |
| `floor` | קומה | Floor | text |  |  |
| `flat` | דירה | Unit | text |  |  |
| `city` | עיר | City | text | ✓ |  |
| `postal_code` | מיקוד | Postal code | digits_text |  |  |
| `country` | מדינת מגורים | Country of residence | country | ✓ |  |

## 6. דרכון · Passport

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `passport_first` | שמות פרטיים (דרכון) | Given names | latin_upper | ✓ |  |
| `passport_last` | שם משפחה (דרכון) | Surname | latin_upper | ✓ |  |
| `passport_number` | מספר דרכון | Passport number | text | ✓ |  |
| `passport_country` | מדינה מנפיקה | Issuing country | country | ✓ |  |
| `passport_issue` | תאריך הנפקה | Issue date | date | ✓ |  |
| `passport_expiry` | תוקף עד | Expiry date | date | ✓ |  |
| `passport_file` | צילום דרכון (פרטי, אינו מוטמע במסמך) | Passport copy (private, never embedded) | process |  | לא חובה |

## 7. חשבון בנק להחזר · Bank account for repayment

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `account_holder` | שם בעל החשבון | Account holder | text | ✓ |  |
| `bank_country` | מדינה | Country | country | ✓ | ברירת מחדל: ישראל |
| `bank_choice` | בנק | Bank | enum:banks_il |  | רשימת כל הבנקים בישראל כולל דיגיטליים (וואן זירו, אש) + "אחר"; רק כשהמדינה ישראל. ממלא את שם הבנק ואת קוד הבנק. לא מוטמע ישירות. |
| `bank_name` | שם הבנק | Bank name | text | ✓ | מוזן חופשי כשהמדינה אינה ישראל או כשנבחר "אחר" |
| `bank_code` | קוד בנק | Bank code | digits_text |  |  |
| `branch` | סניף | Branch | digits_text |  |  |
| `account_number` | מספר חשבון | Account number | digits_text |  |  |
| `iban` | IBAN | IBAN | iban |  |  |
| `bic` | SWIFT / BIC | SWIFT / BIC | bic |  |  |

## 8. פרטי עסקה (אופציונלי) · Deal details (optional)

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `property_id` | מזהה נכס | Property ID | text |  | track ∈ ['D'] |
| `purchase_price` | מחיר הרכישה באירו | Purchase price (€) | eur |  | track ∈ ['D'] |
| `seller` | שם המוכר המשפטי | Seller's legal name | text |  | track ∈ ['D'] |
| `client_notes` | הערות | Notes | process |  |  |

## 9. הצהרת מס · ארה״ב · Tax status · United States

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `us_citizen` | אזרחות ארה״ב? | US citizen? | yesno | ✓ |  |
| `us_tax` | תושבות מס בארה״ב? | US tax resident? | yesno | ✓ |  |
| `green_card` | גרין קארד? | Green card? | yesno | ✓ |  |
| `us_person` | אדם אמריקאי לצורכי מס? | US person for tax purposes? | yesno | ✓ |  |

## 10. תושבויות מס · Tax residencies

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `tax_1_country` | מדינת מס 1 | Jurisdiction 1 | country | ✓ |  |
| `tax_1_tin` | מספר מס (TIN) | Tax ID (TIN) | text |  |  |
| `tax_1_reason` | הסבר להיעדר מספר | Reason TIN unavailable | text | ✓ | tax_1_tin ריק |
| `tax_2_country` | מדינת מס 2 | Jurisdiction 2 | country |  | tax_2_country מולא |
| `tax_2_tin` | מספר מס (TIN) | Tax ID (TIN) | text |  | tax_2_country מולא |
| `tax_2_reason` | הסבר להיעדר מספר | Reason TIN unavailable | text |  | tax_2_tin ריק |

## 11. מקור הכספים · Source of funds

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `wealth` | מקור ההון | Source of wealth | enum:wealth | ✓ |  |
| `purpose` | מטרת ההשקעה | Investment purpose | enum:purpose | ✓ |  |
| `transfer_source` | מקור ההעברה | Transfer source | enum:transfer_source | ✓ |  |
| `pep` | איש ציבור בכיר, קרוב או מקורב? | Politically exposed person? | yesno | ✓ |  |
| `pep_details` | תפקיד וזיקה | Role and relationship | text | ✓ | pep ∈ ['yes'] |

## 12. מוטבים · Beneficiaries

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `nominate` | האם למנות מוטבים? | Nominate beneficiaries? | yesno | ✓ |  |
| `beneficiary_count` | מספר מוטבים | Number of beneficiaries | process |  |  |
| `beneficiary_1_name` | מוטב 1 · שם מלא | Beneficiary 1 · Full name | text | ✓ | nominate ∈ ['yes'] · מוטב 1 |
| `beneficiary_1_id` | זהות / דרכון | ID / Passport | text | ✓ | nominate ∈ ['yes'] · מוטב 1 |
| `beneficiary_1_dob` | תאריך לידה | Birth date | date | ✓ | nominate ∈ ['yes'] · מוטב 1 |
| `beneficiary_1_relation` | קרבה | Relationship | enum:relation | ✓ | nominate ∈ ['yes'] · מוטב 1 |
| `beneficiary_1_sex` | מין | Sex | enum:gender_short | ✓ | nominate ∈ ['yes'] · מוטב 1 |
| `beneficiary_1_share` | חלק (%) | Share (%) | percent | ✓ | nominate ∈ ['yes'] · מוטב 1 |
| `beneficiary_2_name` | מוטב 2 · שם מלא | Beneficiary 2 · Full name | text | ✓ | nominate ∈ ['yes'] · מוטב 2 |
| `beneficiary_2_id` | זהות / דרכון | ID / Passport | text | ✓ | nominate ∈ ['yes'] · מוטב 2 |
| `beneficiary_2_dob` | תאריך לידה | Birth date | date | ✓ | nominate ∈ ['yes'] · מוטב 2 |
| `beneficiary_2_relation` | קרבה | Relationship | enum:relation | ✓ | nominate ∈ ['yes'] · מוטב 2 |
| `beneficiary_2_sex` | מין | Sex | enum:gender_short | ✓ | nominate ∈ ['yes'] · מוטב 2 |
| `beneficiary_2_share` | חלק (%) | Share (%) | percent | ✓ | nominate ∈ ['yes'] · מוטב 2 |
| `beneficiary_3_name` | מוטב 3 · שם מלא | Beneficiary 3 · Full name | text | ✓ | nominate ∈ ['yes'] · מוטב 3 |
| `beneficiary_3_id` | זהות / דרכון | ID / Passport | text | ✓ | nominate ∈ ['yes'] · מוטב 3 |
| `beneficiary_3_dob` | תאריך לידה | Birth date | date | ✓ | nominate ∈ ['yes'] · מוטב 3 |
| `beneficiary_3_relation` | קרבה | Relationship | enum:relation | ✓ | nominate ∈ ['yes'] · מוטב 3 |
| `beneficiary_3_sex` | מין | Sex | enum:gender_short | ✓ | nominate ∈ ['yes'] · מוטב 3 |
| `beneficiary_3_share` | חלק (%) | Share (%) | percent | ✓ | nominate ∈ ['yes'] · מוטב 3 |
| `beneficiary_4_name` | מוטב 4 · שם מלא | Beneficiary 4 · Full name | text | ✓ | nominate ∈ ['yes'] · מוטב 4 |
| `beneficiary_4_id` | זהות / דרכון | ID / Passport | text | ✓ | nominate ∈ ['yes'] · מוטב 4 |
| `beneficiary_4_dob` | תאריך לידה | Birth date | date | ✓ | nominate ∈ ['yes'] · מוטב 4 |
| `beneficiary_4_relation` | קרבה | Relationship | enum:relation | ✓ | nominate ∈ ['yes'] · מוטב 4 |
| `beneficiary_4_sex` | מין | Sex | enum:gender_short | ✓ | nominate ∈ ['yes'] · מוטב 4 |
| `beneficiary_4_share` | חלק (%) | Share (%) | percent | ✓ | nominate ∈ ['yes'] · מוטב 4 |
| `beneficiary_5_name` | מוטב 5 · שם מלא | Beneficiary 5 · Full name | text | ✓ | nominate ∈ ['yes'] · מוטב 5 |
| `beneficiary_5_id` | זהות / דרכון | ID / Passport | text | ✓ | nominate ∈ ['yes'] · מוטב 5 |
| `beneficiary_5_dob` | תאריך לידה | Birth date | date | ✓ | nominate ∈ ['yes'] · מוטב 5 |
| `beneficiary_5_relation` | קרבה | Relationship | enum:relation | ✓ | nominate ∈ ['yes'] · מוטב 5 |
| `beneficiary_5_sex` | מין | Sex | enum:gender_short | ✓ | nominate ∈ ['yes'] · מוטב 5 |
| `beneficiary_5_share` | חלק (%) | Share (%) | percent | ✓ | nominate ∈ ['yes'] · מוטב 5 |

## 13. הצהרות ושליחה · Declarations and submit

| מפתח | עברית | English | פורמט | חובה | תנאי |
|---|---|---|---|---|---|
| `decl_accuracy` | אישור נכונות המידע | Information accuracy | process | ✓ |  |
| `decl_understanding` | הצהרת הבנת התוכן | Acknowledgement of understanding | process | ✓ |  |
| `decl_privacy` | קבלה ופרטיות | Acceptance and privacy | process | ✓ |  |
| `decl_esign` | הסכמה לחתימה ומסירה אלקטרונית | Electronic execution consent | process | ✓ |  |

