// Only sessions started by an email ownership proof carry a verified recipient address.
export const sessionEmail = "ALTER TABLE sessions ADD COLUMN verified_email TEXT;";
