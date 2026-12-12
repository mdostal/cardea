// The talk page (s1-livekit-runtime): joins the room with the credential the talk server embedded,
// publishes the microphone, plays the receptionist's audio and shows both sides' transcripts. Text from
// the room is shown with textContent only, never as HTML. Runs in the browser with the livekit-client
// UMD bundle loaded as `LivekitClient`.
(() => {
  const { Room, RoomEvent, Track } = window.LivekitClient;
  const config = JSON.parse(document.getElementById('talk-config').textContent);
  const startButton = document.getElementById('start');
  const muteButton = document.getElementById('mute');
  const hangupButton = document.getElementById('hangup');
  const status = document.getElementById('status');
  const transcript = document.getElementById('transcript');
  const room = new Room({ adaptiveStream: false, dynacast: false });
  let muted = false;

  const setStatus = (text) => {
    status.textContent = text;
  };

  // One line per transcript segment, updated in place while it is still being spoken.
  const lines = new Map();
  const showLine = (id, who, text) => {
    let line = lines.get(id);
    if (!line) {
      line = document.createElement('div');
      line.className = 'line';
      const label = document.createElement('span');
      label.className = 'who';
      label.textContent = `${who}: `;
      line.append(label, document.createElement('span'));
      lines.set(id, line);
      transcript.append(line);
    }
    line.lastChild.textContent = text;
    transcript.scrollTop = transcript.scrollHeight;
  };

  room.registerTextStreamHandler('lk.transcription', async (reader, participant) => {
    const who = participant.identity === room.localParticipant.identity ? 'You' : 'Receptionist';
    const id = reader.info.attributes?.['lk.segment_id'] ?? reader.info.id;
    let text = '';
    for await (const chunk of reader) {
      text += chunk;
      showLine(id, who, text);
    }
  });

  room.on(RoomEvent.TrackSubscribed, (track) => {
    if (track.kind !== Track.Kind.Audio) return;
    const element = track.attach();
    element.hidden = true;
    document.body.append(element);
  });
  room.on(RoomEvent.TrackUnsubscribed, (track) => {
    for (const element of track.detach()) element.remove();
  });
  room.on(RoomEvent.Disconnected, () => {
    setStatus('The conversation has ended. Run `cardea talk --voice` for a new link.');
    startButton.disabled = true;
    muteButton.disabled = true;
    hangupButton.disabled = true;
  });

  startButton.addEventListener('click', async () => {
    startButton.disabled = true;
    setStatus('Connecting…');
    try {
      await room.connect(config.serverUrl, config.accessToken);
      await room.startAudio();
      await room.localParticipant.setMicrophoneEnabled(true);
      muteButton.disabled = false;
      hangupButton.disabled = false;
      setStatus('Connected. Speak when you are ready.');
    } catch (error) {
      setStatus(`Could not start: ${error instanceof Error ? error.message : 'unknown error'}.`);
      await room.disconnect();
    }
  });

  muteButton.addEventListener('click', async () => {
    muted = !muted;
    await room.localParticipant.setMicrophoneEnabled(!muted);
    muteButton.textContent = muted ? 'Unmute' : 'Mute';
    setStatus(muted ? 'Muted.' : 'Connected. Speak when you are ready.');
  });

  hangupButton.addEventListener('click', () => {
    room.disconnect();
  });
})();
