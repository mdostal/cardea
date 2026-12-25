# Meeting camera bones (PANT-3431)

For the 3D camera in PANT-3428, use the existing voice-driven jaw and blink hinges. Bake four gaze directions around each eye at load time, using Talk's 25 degree range. Prefer authored gaze shapes. Apply the head turn after these movements in WebGL, around the bone and weighted by the skin so shoulders stay still. Keep the whole-model turn when no head influences the mesh.

Check both skinned vertices and rigid children, VRM and named bones, and a synthetic face without authored shapes on the Chromium camera. Keep the existing 15 fps budget and still-picture fallback. Face selection, 2D layers and product benchmarks belong to the other stories.
