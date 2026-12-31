# Motion limits: cast picker

Written by the ui-designer in the specialist's place. Uses `--motion-quick` (120 ms), `--motion-calm` (220 ms) and `--motion-out`.

- **One thing moves**: only the large tile is alive. The eleven small tiles are still pictures; no blink, no hover play. Eleven faces moving at once distract and cost frames.
- **Hover and press**: border colour in 120 ms; press scales to 0.99. No lift, tilt, glow or shadow growth.
- **Choosing**: the tick and border appear in 120 ms. The large tile cross-fades old face to new in 220 ms and starts in the present state, settled, with no entrance trick. A second press during the fade goes straight to the newest.
- **Never empty**: the old face stays until the first frame of the new one is ready.
- **2D to 3D after a fetch**: cross-fade in 220 ms at the same pose and frame. If the 3D cannot be drawn, 2D stays with no flash.
- **State buttons**: the shared driver does the movement (300 ms blend). The page adds no animation of its own. A pleased or goodbye preview runs once, then goes back to listening.
- **Loading**: still boxes in the final size, no shimmer. No layout shift when pictures arrive.
- **Fetching**: the bar follows real progress; no endless spinner when the size is known. No celebration at the end.
- **Status line**: appears with a 120 ms fade, its room is reserved, and it does not vanish by a timer.
- **Reduced motion** (`prefers-reduced-motion: reduce`, or the assistant's "calm"): every fade and scale is 0 ms; the large tile shows the expression only, with no blink, gaze, nod or sway. The mouth moves only during "Hear and see it", which the person started.
- **Pause**: the large tile stops drawing when it is off screen or the tab is hidden. It has a "Pause" button, since it moves for more than five seconds (WCAG 2.2.2); the choice holds for the visit.
- **No flashing**: nothing changes brightness more than three times a second. Farol's lamp stays steady.
- **Budget**: opacity and transform only; one drawing at a time, 15 frames a second is enough; opening the page loads no 3D file.
- **Same code**: preview movement comes from the meeting's driver, so page and meeting agree. A nicer page-only movement is a fault.
