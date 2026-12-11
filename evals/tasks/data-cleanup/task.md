---
id: data-cleanup
timeout_s: 600
tags: [data, csv]
---
Clean up uploads/contacts.csv and save the result as outputs/contacts_clean.csv with exactly these columns: name, email, phone.

- Names in normal title case ("Ana Patel"), with no extra spaces.
- Emails lower case and trimmed.
- Phone numbers in E.164 format, e.g. +14155550123 (they are all US numbers).
- One row per person: remove duplicates (the same email is the same person).
