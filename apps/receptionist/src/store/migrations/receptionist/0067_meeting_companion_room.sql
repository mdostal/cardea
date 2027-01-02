-- Where a room line may go in one meeting: nowhere, aloud or the meeting chat.
-- Null follows the role's `meetings.companion.room_voice`, aloud. Holds no word of a meeting.
alter table meeting_companion add column room text check (room in ('private', 'voice', 'chat'));
