import { providers } from './records.js';

// Keep briefing marks out of the underlying layer manager and saved views.
export function globe(getApp = () => window.__godsEyeView, getCesium = () => window.Cesium) {
  let dots, scene, timer;
  function clear() {
    clearTimeout(timer);
    if (dots && !scene.isDestroyed()) {
      scene.primitives.remove(dots);
      scene.requestRender();
    }
    dots = null;
  }

  function center() {
    const viewer = getApp()?.viewer;
    const C = getCesium();
    if (!viewer || !C) return null;
    const { canvas, camera } = viewer.scene;
    const pixel = new C.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2);
    const pos = camera.pickEllipsoid(pixel, C.Ellipsoid.WGS84);
    if (!pos) return null;
    const location = C.Cartographic.fromCartesian(pos);
    return { lon: C.Math.toDegrees(location.longitude), lat: C.Math.toDegrees(location.latitude) };
  }

  function plot(rows, temporary = false) {
    clear();
    scene = getApp()?.viewer?.scene;
    const C = getCesium();
    if (!scene || !C || scene.isDestroyed()) return false;
    if (!rows.length) return true;
    dots = scene.primitives.add(new C.PointPrimitiveCollection());
    for (const row of rows) {
      dots.add({
        position: C.Cartesian3.fromDegrees(row.lon, row.lat, 1500),
        pixelSize: temporary ? 14 : 7, outlineWidth: temporary ? 3 : 1,
        outlineColor: C.Color.fromCssColorString(temporary ? '#ffffff' : '#11191e'),
        color: C.Color.fromCssColorString(providers[row.key].color),
      });
    }
    scene.requestRender();
    if (temporary) timer = setTimeout(clear, 12000);
    return true;
  }

  function locate(row, reducedMotion) {
    const viewer = getApp()?.viewer;
    const C = getCesium();
    if (!viewer || !C || viewer.isDestroyed()) return false;
    viewer.trackedEntity = undefined;
    viewer.camera.flyTo({
      destination: C.Cartesian3.fromDegrees(row.lon, row.lat, 450000),
      duration: reducedMotion ? 0 : 1.4,
    });
    return plot([row], true);
  }
  return { clear, center, plot, locate };
}
