import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "CUEVA · Un lugar para avanzar",
    short_name: "CUEVA",
    description: "El espacio digital de CUEVA.",
    lang: "es-AR",
    start_url: "/cuenta",
    scope: "/",
    display: "standalone",
    background_color: "#f6f6f3",
    theme_color: "#f6f6f3",
    share_target: {
      action: "/comprobante-compartido",
      method: "POST",
      enctype: "multipart/form-data",
      params: { files: [{ name: "receipt", accept: ["image/jpeg", "image/png", "application/pdf", ".jpg", ".jpeg", ".png", ".pdf"] }] },
    },
    icons: [
      { src: "/api/pwa/icon/192", sizes: "192x192", type: "image/png" },
      { src: "/api/pwa/icon/512", sizes: "512x512", type: "image/png" },
      {
        src: "/brand/cueva-symbol.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
  };
}
