"""Canonical HARMONY field definitions.

Each canonical key is the single source of truth for one answer. The PDF
targets are derived from the AcroForm names `{lang}_{page}_{key}` by an exact
name match (never fuzzy text matching) in build_mapping.py.

source : client | admin | process | config
phase  : the phase in which the field becomes required
         submit  -> required in the client's initial submission
         issue   -> required before "issue for signature" (admin readiness)
         sign    -> filled by the signature provider during signing
         never   -> never required (optional)
when   : optional condition (field is deleted from output when it does not apply)
format : how the value is rendered in the PDF
"""

YES_NO = "yesno"

F = {}


def f(key, source, phase, fmt, he, en, when=None, **extra):
    F[key] = dict(source=source, phase=phase, format=fmt, labels={"he": he, "en": en}, when=when, **extra)


# --- header -------------------------------------------------------------
f("project", "client", "submit", "enum:projects", "פרויקט", "Project")
f("application_id", "process", "never", "empty", "מספר בקשה", "Application ID",
  note="Always left blank in all four instances (spec).")

# --- 01 personal ----------------------------------------------------------
f("first_name", "client", "submit", "text", "שם פרטי", "First name")
f("last_name", "client", "submit", "text", "שם משפחה", "Last name")
f("full_name", "client", "submit", "text", "שם מלא בתעודה", "Full legal name",
  note="Entered explicitly as on the ID document; never derived from first+last.")
f("id_number", "client", "submit", "digits_text", "תעודת זהות", "National ID")
f("birth_date", "client", "submit", "date", "תאריך לידה", "Date of birth")
f("gender", "client", "submit", "enum:gender", "מין", "Sex")
f("marital_status", "client", "submit", "enum:marital", "מצב משפחתי", "Marital status")
f("birth_place", "client", "submit", "text", "עיר ומדינת לידה", "City and country of birth")
f("citizenships", "client", "submit", "countries", "אזרחויות", "Citizenships")
f("occupation", "client", "submit", "text", "עיסוק", "Occupation")
f("email", "client", "submit", "email", "דוא״ל", "Email")
f("mobile", "client", "submit", "phone", "נייד וקידומת מדינה", "Mobile with country code")
f("street", "client", "submit", "text", "רחוב ומספר בית", "Street and number")
f("entrance", "client", "never", "text", "כניסה", "Entrance")
f("floor", "client", "never", "text", "קומה", "Floor")
f("flat", "client", "never", "text", "דירה", "Unit")
f("city", "client", "submit", "text", "עיר", "City")
f("postal_code", "client", "never", "digits_text", "מיקוד", "Postal code")
f("country", "client", "submit", "country", "מדינת מגורים", "Country of residence")

# --- 02 passport ------------------------------------------------------------
f("passport_first", "client", "submit", "latin_upper", "שמות פרטיים (דרכון)", "Given names")
f("passport_last", "client", "submit", "latin_upper", "שם משפחה (דרכון)", "Surname")
f("passport_number", "client", "submit", "text", "מספר דרכון", "Passport number")
f("passport_country", "client", "submit", "country", "מדינה מנפיקה", "Issuing country")
f("passport_issue", "client", "submit", "date", "תאריך הנפקה", "Issue date")
f("passport_expiry", "client", "submit", "date", "תוקף עד", "Expiry date")

# --- 03 amount + bank --------------------------------------------------------
f("amount", "client", "submit", "eur", "סכום כולל באירו (€)", "Total amount in EUR (€)")
f("account_holder", "client", "submit", "text", "שם בעל החשבון", "Account holder")
f("bank_name", "client", "submit", "text", "שם הבנק", "Bank name")
f("bank_country", "client", "submit", "country", "מדינה", "Country")
f("bank_code", "client", "never", "digits_text", "קוד בנק", "Bank code")
f("branch", "client", "never", "digits_text", "סניף", "Branch")
f("account_number", "client", "never", "digits_text", "מספר חשבון", "Account number")
f("iban", "client", "never", "iban", "IBAN", "IBAN")
f("bic", "client", "never", "bic", "SWIFT / BIC", "SWIFT / BIC")

# --- 04 terms (commercial, admin) ---------------------------------------------
TERMS = {"field": "track", "in": ["A", "B", "C"]}
f("fixed_rate", "admin", "issue", "percent", "ריבית שנתית קבועה (%)", "Fixed annual rate (%)", when=TERMS)
f("months", "admin", "issue", "int", "תקופת ההשקעה בחודשים", "Term in months", when=TERMS)
f("fee_pct", "admin", "issue", "percent", "דמי ניהול מהריבית ברוטו (%)", "Fee on gross interest (%)", when=TERMS)
f("track", "client", "submit", "enum:track", "מסלול נבחר", "Selected track")
f("option_until", "admin", "issue", "date", "מועד אחרון למימוש", "Exercise deadline",
  when={"field": "track", "in": ["C"]})
D = {"field": "track", "in": ["D"]}
f("property_id", "admin", "issue", "text", "מזהה נכס", "Property ID", when=D)
f("purchase_price", "admin", "issue", "eur", "מחיר הרכישה באירו", "Purchase price (€)", when=D)
f("seller", "admin", "issue", "text", "שם המוכר המשפטי", "Seller's legal name", when=D)

# --- 05 FATCA / CRS ------------------------------------------------------------
f("us_citizen", "client", "submit", YES_NO, "אזרחות ארה״ב?", "US citizen?")
f("us_tax", "client", "submit", YES_NO, "תושבות מס בארה״ב?", "US tax resident?")
f("green_card", "client", "submit", YES_NO, "גרין קארד?", "Green card?")
f("us_person", "client", "submit", YES_NO, "אדם אמריקאי לצורכי מס?", "US person for tax purposes?")
for n in (1, 2):
    ph = "submit" if n == 1 else "never"
    wc = None if n == 1 else {"field": "tax_2_country", "present": True}
    f(f"tax_{n}_country", "client", ph, "country", f"מדינת מס {n}", f"Jurisdiction {n}", when=wc)
    f(f"tax_{n}_tin", "client", "never", "text", "מספר מס (TIN)", "Tax ID (TIN)", when=wc)
    f(f"tax_{n}_reason", "client", ph if n == 1 else "never", "text", "הסבר להיעדר מספר", "Reason TIN unavailable",
      when={"field": f"tax_{n}_tin", "empty": True, "and_present": f"tax_{n}_country"})

# --- 06 AML -----------------------------------------------------------------------
f("wealth", "client", "submit", "enum:wealth", "מקור ההון", "Source of wealth")
f("purpose", "client", "submit", "enum:purpose", "מטרת ההשקעה", "Investment purpose")
f("transfer_source", "client", "submit", "enum:transfer_source", "מקור ההעברה", "Transfer source")
f("pep", "client", "submit", YES_NO, "איש ציבור בכיר, קרוב או מקורב?", "Politically exposed person?")
f("pep_details", "client", "submit", "text", "תפקיד וזיקה", "Role and relationship",
  when={"field": "pep", "in": ["yes"]})

# --- 08 beneficiaries ---------------------------------------------------------------
f("nominate", "client", "submit", YES_NO, "האם למנות מוטבים?", "Nominate beneficiaries?")
f("total_share", "process", "submit", "percent", "סך חלקי המוטבים (%)", "Total allocated (%)",
  when={"field": "nominate", "in": ["yes"]}, note="Computed on the server from the shares; must equal 100.")
for n in range(1, 6):
    w = {"field": "nominate", "in": ["yes"], "beneficiary": n}
    f(f"beneficiary_{n}_name", "client", "submit", "text", f"מוטב {n} · שם מלא", f"Beneficiary {n} · Full name", when=w)
    f(f"beneficiary_{n}_id", "client", "submit", "text", "זהות / דרכון", "ID / Passport", when=w)
    f(f"beneficiary_{n}_dob", "client", "submit", "date", "תאריך לידה", "Birth date", when=w)
    f(f"beneficiary_{n}_relation", "client", "submit", "enum:relation", "קרבה", "Relationship", when=w)
    f(f"beneficiary_{n}_sex", "client", "submit", "enum:gender_short", "מין", "Sex", when=w)
    f(f"beneficiary_{n}_share", "client", "submit", "percent", "חלק (%)", "Share (%)", when=w)

# --- process / provider / company approval -----------------------------------------
f("signed_date", "process", "sign", "date", "תאריך חתימה", "Date signed",
  note="Filled by the signature provider with the client's completion date (Asia/Jerusalem) before sealing.")
f("signature", "process", "sign", "signature", "חתימת המשקיע", "Investor signature",
  note="Provider signature anchor. Requires a deliberate action by the investor on every page.")
f("officer", "config", "issue", "officer", "מורשה חתימה ותפקיד", "Authorised officer and role")
f("approved_date", "process", "issue", "date", "תאריך אישור", "Approval date",
  note="Actual day of Sivan's approval in Israel (Asia/Jerusalem).")
f("officer_signature", "process", "issue", "overlay", "אישור הצד המתקשר", "Contracting party approval",
  note="Stamp + signature overlay, only after authorised approval.",
  overlay={"order": ["stamp", "signature"], "align": "center", "keep_aspect": True, "size_pt": [172, 55]})

# --- process-only (no PDF target) -------------------------------------------------------
NO_TARGET = {
    "client_language": ("client", "submit", "שפת הלקוח", "Client language"),
    "wa_opt_in": ("client", "never", "הסכמה לקבלת הודעות WhatsApp", "WhatsApp opt-in"),
    "decl_accuracy": ("client", "submit", "אישור נכונות המידע", "Information accuracy"),
    "decl_understanding": ("client", "submit", "הצהרת הבנת התוכן", "Acknowledgement of understanding"),
    "decl_privacy": ("client", "submit", "קבלה ופרטיות", "Acceptance and privacy"),
    "decl_esign": ("client", "submit", "הסכמה לחתימה ומסירה אלקטרונית", "Electronic execution consent"),
    "passport_file": ("client", "submit", "צילום דרכון (פרטי, אינו מוטמע במסמך)", "Passport copy (private, never embedded)"),
    "client_notes": ("client", "never", "הערות", "Notes"),
    "beneficiary_count": ("client", "never", "מספר מוטבים", "Number of beneficiaries"),
}
for k, (src, ph, he, en) in NO_TARGET.items():
    F[k] = dict(source=src, phase=ph, format="process", labels={"he": he, "en": en}, when=None, process_only=True)
