"use client";

import { GeoJSON, MapContainer, Marker, Popup, Tooltip } from "react-leaflet";
import L from "leaflet";
import type { FeatureCollection } from "geojson";
import "leaflet/dist/leaflet.css";
import { successStories } from "@/lib/data/success-stories";
import { useLanguage } from "@/components/providers/LanguageProvider";
import regions from "./germany.json";
import styles from "./SuccessMap.module.css";

// Natural Earth 5.1.2, Admin 1 (10m), simplified together to preserve shared borders.
// Shipped in the lazy map chunk so panning and zooming never contact a tile server.
const germany = regions as FeatureCollection;
const bounds = L.geoJSON(germany).getBounds();
const pin = L.divIcon({
  className: styles.pin,
  iconSize: [18, 18],
  iconAnchor: [9, 9],
  popupAnchor: [0, -10],
});
const labelOnLeft = new Set(["essen", "cologne", "frankfurt", "stuttgart", "leipzig"]);

export const SuccessMap = () => {
  const { lang } = useLanguage();
  return (
    <div className="h-[600px] w-full overflow-hidden rounded-lg border border-gray-200 shadow-lg md:h-[80vh]">
      <MapContainer
        bounds={bounds}
        boundsOptions={{ padding: [18, 24] }}
        maxBounds={bounds.pad(0.25)}
        maxBoundsViscosity={1}
        zoomSnap={0.25}
        minZoom={4}
        maxZoom={10}
        className={styles.map}
        scrollWheelZoom={false}
        attributionControl={false}
      >
        <GeoJSON
          data={germany}
          style={{ color: "#8daeb3", weight: 1, fillColor: "#f8fcfa", fillOpacity: 1 }}
          interactive={false}
        />
        {successStories.map((city) => (
          <Marker key={city.id} position={city.position} icon={pin} title={city.city} riseOnHover>
            <Tooltip
              permanent
              direction={labelOnLeft.has(city.id) ? "left" : "right"}
              offset={[0, 0]}
              className={styles.label}
            >
              {city.city}
            </Tooltip>
            <Popup>
              <div className="min-w-[175px] p-1">
                <h3 className="mb-2 text-lg font-bold text-primary">{city.city}</h3>
                <strong>
                  {city.candidateCount}+{" "}
                  {lang === "vn" ? "Nhân sự" : lang === "en" ? "Placements" : "Vermittlungen"}
                </strong>
                <div className="mt-2 text-xs text-gray-600">{city.jobTypes.join(", ")}</div>
              </div>
            </Popup>
          </Marker>
        ))}
        <span className={styles.credit}>Natural Earth</span>
      </MapContainer>
    </div>
  );
};
