# Improvement ideas

Ideas from the 11-28 brainstorm, aimed at the owner's two complaints. Items are in order of value for effort.

**Status (11-29):** built as Stage 6b ([PLAN.md](PLAN.md#stage-6b-realism-pass-m)), except the stretch items: pose refinement (8), free walking (10) and splatting (11) are not done. Walking items 1–7 and 9 and all weather ideas 1–7 are done (body motion, item 4, was then removed at the owner's request; the nadir clean-up, item 9, now uses a rider mask); the effects decision below was taken by the owner ("work on all the improvements").

## 1. Walking should feel like walking in the real world

### What is wrong now

- **Too fast:** cruising speed is 6.5 m/s (about 23 km/h, cycling speed). People walk at about 1.4 m/s.
- **Corners at every pano:** the camera moves in a straight line from pano to pano (`uCam = offset × travel` in `PanoViewer.ts`), so the direction changes sharply at each one.
- **Ghosting mid-step:** the two depth meshes are drawn into separate targets and blended by `smoothstep(0.2, 0.8)`. Where the meshes disagree, edges show twice or smear.
- **Wobble:** small errors in the SfM position and rotation of each pano make the horizon tilt and facades drift a little from step to step.
- **Depth scales don't match:** walking uses the fixed 2.2 m ground calibration (off by about 1.1× on the bike captures), so the two meshes of a step have different sizes.

### Quick wins (frontend only)

1. **Smooth camera path.** Run a Catmull-Rom spline (centripetal) through the pano positions of the sequence instead of straight segments. Low-pass filter the height so the camera doesn't step up or down.
2. **Smooth rotations.** Average (slerp) each pano's rotation with its neighbours' along the sequence, so the horizon stays level. Keep each pano's own rotation at the moment of arrival so the still view stays exact.
3. **Real walking speed.** A "Walk" mode at about 1.5 m/s as the default, with Shift (or a ⚙ setting) for the current 6.5 m/s glide. Do this after items 1, 2 and 5, because slow walking shows the warp's flaws for longer.
4. **Body motion.** An optional small head bob (1–2 cm at about 1.8 Hz, scaled by speed), a slight side sway, and the view easing towards the walking direction. Off in ⚙ for people who don't like it.
5. **Slight motion blur** scaled by speed. It hides warp artefacts and feels natural.

### Better rendering

6. **One depth buffer instead of a blend.** Render both meshes into the same depth buffer so the nearer surface wins (correct occlusion). Weight each pixel by how close each pano's ray is to the camera's ray ("unstructured lumigraph" weighting) instead of using one global mix. This removes most of the double edges.
7. **Depth scales that agree between neighbours.** Find a scale per pair of neighbouring panos on their overlap, as Compare already does (`estimateDepthScale`), and store it with the link.
8. **Pose refinement (backend).** Match SuperPoint/LightGlue features (open models) between neighbouring panos to refine the relative pose and depth scale. This fixes drift and wobble at the source. Store the result next to `depth.json`.
9. **Nadir clean-up.** Mask out the cyclist or car under the camera, which moves with you, and fill the area with ground from the neighbouring panos (or blur it).

### Stretch

10. **Free walking.** Move continuously with WASD along a corridor of the street and render from the nearest 2–3 panos, instead of jumping from pano to pano. Needs items 6 and 7 first.
11. **Gaussian splatting for the demo route.** Train one 3D scene from the route's panos offline. This would look the most real, but training on MPS is slow and uncertain, so treat it as research.

## 2. Weather looks should look like an effect, not a new panorama

### What is wrong now

Presets regenerate the whole image with SD img2img at strength 0.55–0.7 (Snow is 0.65). At that strength the model repaints facades, signs and textures, so the result reads as a different place instead of the same street with snow on it.

### Ideas

1. **Keep the photo's detail.** Split the photo and the look into fine detail and broad tones (a guided or bilateral filter), and recombine the photo's detail with the look's tones and light. This is cheap and also works on looks that are already stored.
2. **Intensity slider and reveal.** Blend photo and look in the shader from 0 to 100% (a slider in the Looks card). When a look is applied, animate it in over about 2 s (snow building up on surfaces that face up first), so it reads as weather arriving, not a cut.
3. **Weather only where it belongs.** Build region masks from what we already have (depth normals + the SegFormer sky mask):
   - snow on surfaces that face up (ground, roofs, ledges)
   - wet, darker ground for rain
   - sky replacement for overcast or storm

   Run diffusion only inside the masks (inpainting) at low strength (about 0.3), and leave facades as photographed.
4. **Stronger structure control.** Combine ControlNet Canny (or lineart) with Depth at a higher scale, so windows and signs stay in place even at higher strength.
5. **Depth fog.** `I · e^(−βd) + A · (1 − e^(−βd))` with the real depth map: far buildings fade and near ones stay sharp. It is physically based and adds no invented pixels.
6. **Moving particles.** Rain streaks and snowflakes drawn in 3D world space, with parallax and hidden behind buildings by the depth mesh. Motion is the strongest sign that something is an effect.
7. **Wet-ground reflections.** Mirror the panorama across the ground plane using depth, masked to wet ground and puddles.

### Decision needed

On 11-24 the owner removed the cheap fog, rain and snow overlays ("data only, no weather effects over the photo"). Ideas 5–7 bring effects back, but this time they use depth and are part of a Look (toggled with `B`), not drawn over the photo by default. The owner must approve that before work starts, and then the Weather convention in [CLAUDE.md](CLAUDE.md) needs updating.

## Suggested order

1. **Walking quick wins:** smooth path and rotations, then walking speed and body motion.
2. **Looks:** detail transfer and the intensity slider (fast, works on stored looks), then masked inpainting at low strength.
3. **Walking quality:** one depth buffer with per-pixel weights, then neighbour depth scales.
4. **Effects (if approved):** depth fog, particles, reflections.
5. **Stretch:** pose refinement, free walking, splatting.

After each change, measure frame times: walking must still hold 60 fps.
