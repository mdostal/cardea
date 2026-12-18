-- Keep the old rows until the install transaction commits. Only the application has
-- the install salt, so migrateContactLevels finishes the move on open.
ALTER TABLE contact_levels RENAME TO legacy_contact_levels;
ALTER TABLE handovers RENAME TO legacy_handovers;
