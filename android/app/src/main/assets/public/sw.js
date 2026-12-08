/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-afac4cd2'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "pwa-maskable-512x512.png",
    "revision": "d7730a5c39c52957158dfaa6d56cbdac"
  }, {
    "url": "pwa-512x512.png",
    "revision": "954da87805573edbb1c38eacfe5a1e3e"
  }, {
    "url": "pwa-192x192.png",
    "revision": "453aa42b35119f695e601f29a5f56a2a"
  }, {
    "url": "og-cover.png",
    "revision": "cc24ba16414de7c7fa3e2c9510d915a5"
  }, {
    "url": "index.html",
    "revision": "f378b246fac02b56700ccab79a92b8a4"
  }, {
    "url": "icon.svg",
    "revision": "dd59ad80e22f058b279c50bd072ed6e4"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "6b50913130b409ecf2306fc96d7a37e8"
  }, {
    "url": "tesseract/worker.min.js",
    "revision": "b1ab464237e687b323da236fff45ba05"
  }, {
    "url": "tesseract/tesseract-core-simd-lstm.wasm.js",
    "revision": "2bd630487581a49b7d7cce1bfe42314c"
  }, {
    "url": "tesseract/tesseract-core-simd-lstm.wasm",
    "revision": "edf0565f7ba1b9fe45682847ffb257eb"
  }, {
    "url": "tesseract/tesseract-core-relaxedsimd-lstm.wasm.js",
    "revision": "f267f4efd6219843707c73b3a9a70604"
  }, {
    "url": "tesseract/tesseract-core-relaxedsimd-lstm.wasm",
    "revision": "509dc556e6e7d4f8428381efa6a6e3bf"
  }, {
    "url": "tesseract/tesseract-core-lstm.wasm.js",
    "revision": "a3c227d2e04b7be5d1ef50d75f3a5ee3"
  }, {
    "url": "tesseract/tesseract-core-lstm.wasm",
    "revision": "13071c2498108b146f004f69fe13df67"
  }, {
    "url": "tessdata/urd.traineddata",
    "revision": "6150d7b7397b6f67b888e429adc94ba9"
  }, {
    "url": "tessdata/eng.traineddata",
    "revision": "d1be414fbb296b3ad777bfca655e194e"
  }, {
    "url": "tessdata/ara.traineddata",
    "revision": "5de9e65d1ee8fa9a4fd644cee2a7cbf9"
  }, {
    "url": "pdfjs/wasm/quickjs-eval.wasm",
    "revision": "6bb1f3fb5c3843d0a30ca66f4fb8b51f"
  }, {
    "url": "pdfjs/wasm/quickjs-eval.js",
    "revision": "09b2ab789dafda562b60dca31b2f3711"
  }, {
    "url": "pdfjs/wasm/qcms_bg.wasm",
    "revision": "6cbf49afb11a3f4266a05fa334d38d69"
  }, {
    "url": "pdfjs/wasm/openjpeg_nowasm_fallback.js",
    "revision": "84ca6760c86796cea2e10588dfe1c93a"
  }, {
    "url": "pdfjs/wasm/openjpeg.wasm",
    "revision": "42996095ae57bd308c690be001bca626"
  }, {
    "url": "pdfjs/wasm/jbig2_nowasm_fallback.js",
    "revision": "802ec05c40f0ae9f581cdc997360bf00"
  }, {
    "url": "pdfjs/wasm/jbig2.wasm",
    "revision": "c55c187140683a15525797eaabd07656"
  }, {
    "url": "pdfjs/standard_fonts/LiberationSans-Regular.ttf",
    "revision": "dceebf9db79d2acf4a12b8ef7c6fda3e"
  }, {
    "url": "pdfjs/standard_fonts/LiberationSans-Italic.ttf",
    "revision": "d235bec3a6ae3a86fec2a79f2ab42c97"
  }, {
    "url": "pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf",
    "revision": "c190aa8a01fe181754e83d8fe9d6425d"
  }, {
    "url": "pdfjs/standard_fonts/LiberationSans-Bold.ttf",
    "revision": "a720cdc76cacedfaaddc13de2bb7e6b5"
  }, {
    "url": "fonts/Outfit.ttf",
    "revision": "e31a3aa5fce3366bcadb8e9027f26178"
  }, {
    "url": "fonts/NotoNastaliqUrdu.ttf",
    "revision": "3dcb619f91f4d4cbe9fab302c30e76ca"
  }, {
    "url": "fonts/NotoNaskhArabic.ttf",
    "revision": "3a7ec93ba2306756b72cc0ef938c78bc"
  }, {
    "url": "fonts/Lora.ttf",
    "revision": "e71368f221227338edf6af09034a5062"
  }, {
    "url": "fonts/JetBrainsMono.ttf",
    "revision": "4d05bb0e4a6903fc39fac52353f8e3d9"
  }, {
    "url": "assets/workbox-window.prod.es5-Bd17z0YL.js",
    "revision": null
  }, {
    "url": "assets/web-CrbF4Bhn.js",
    "revision": null
  }, {
    "url": "assets/src-DvP9LdLC.js",
    "revision": null
  }, {
    "url": "assets/pdf.worker.min-UqOn5EDC.js",
    "revision": null
  }, {
    "url": "assets/pdf.worker.min-CIqJB0yW.mjs",
    "revision": null
  }, {
    "url": "assets/ocrPreprocess.worker-EWxnFxnQ.js",
    "revision": null
  }, {
    "url": "assets/ocrPreprocess.worker-CFWeHpJV.js",
    "revision": null
  }, {
    "url": "assets/inter-vietnamese-700-normal-DlLaEgI2.woff2",
    "revision": null
  }, {
    "url": "assets/inter-vietnamese-700-normal-BZaoP0fm.woff",
    "revision": null
  }, {
    "url": "assets/inter-vietnamese-600-normal-Cc8MFFhd.woff2",
    "revision": null
  }, {
    "url": "assets/inter-vietnamese-600-normal-BuLX-rYi.woff",
    "revision": null
  }, {
    "url": "assets/inter-vietnamese-500-normal-mJboJaSs.woff",
    "revision": null
  }, {
    "url": "assets/inter-vietnamese-500-normal-DOriooB6.woff2",
    "revision": null
  }, {
    "url": "assets/inter-vietnamese-400-normal-DMkecbls.woff2",
    "revision": null
  }, {
    "url": "assets/inter-vietnamese-400-normal-Bbgyi5SW.woff",
    "revision": null
  }, {
    "url": "assets/inter-latin-ext-700-normal-TidjK2hL.woff",
    "revision": null
  }, {
    "url": "assets/inter-latin-ext-700-normal-Ca8adRJv.woff2",
    "revision": null
  }, {
    "url": "assets/inter-latin-ext-600-normal-D2bJ5OIk.woff2",
    "revision": null
  }, {
    "url": "assets/inter-latin-ext-600-normal-CIVaiw4L.woff",
    "revision": null
  }, {
    "url": "assets/inter-latin-ext-500-normal-CV4jyFjo.woff2",
    "revision": null
  }, {
    "url": "assets/inter-latin-ext-500-normal-BxGbmqWO.woff",
    "revision": null
  }, {
    "url": "assets/inter-latin-ext-400-normal-C1nco2VV.woff2",
    "revision": null
  }, {
    "url": "assets/inter-latin-ext-400-normal-77YHD8bZ.woff",
    "revision": null
  }, {
    "url": "assets/inter-latin-700-normal-Yt3aPRUw.woff2",
    "revision": null
  }, {
    "url": "assets/inter-latin-700-normal-BLAVimhd.woff",
    "revision": null
  }, {
    "url": "assets/inter-latin-600-normal-LgqL8muc.woff2",
    "revision": null
  }, {
    "url": "assets/inter-latin-600-normal-CiBQ2DWP.woff",
    "revision": null
  }, {
    "url": "assets/inter-latin-500-normal-Cerq10X2.woff2",
    "revision": null
  }, {
    "url": "assets/inter-latin-500-normal-BL9OpVg8.woff",
    "revision": null
  }, {
    "url": "assets/inter-latin-400-normal-CyCys3Eg.woff",
    "revision": null
  }, {
    "url": "assets/inter-latin-400-normal-C38fXH4l.woff2",
    "revision": null
  }, {
    "url": "assets/inter-greek-ext-700-normal-qfdV9bQt.woff2",
    "revision": null
  }, {
    "url": "assets/inter-greek-ext-700-normal-BoQ6DsYi.woff",
    "revision": null
  }, {
    "url": "assets/inter-greek-ext-600-normal-DRtmH8MT.woff2",
    "revision": null
  }, {
    "url": "assets/inter-greek-ext-600-normal-B8X0CLgF.woff",
    "revision": null
  }, {
    "url": "assets/inter-greek-ext-500-normal-C4iEst2y.woff2",
    "revision": null
  }, {
    "url": "assets/inter-greek-ext-500-normal-2j5mBUwD.woff",
    "revision": null
  }, {
    "url": "assets/inter-greek-ext-400-normal-KugGGMne.woff",
    "revision": null
  }, {
    "url": "assets/inter-greek-ext-400-normal-DGGRlc-M.woff2",
    "revision": null
  }, {
    "url": "assets/inter-greek-700-normal-C3JjAnD8.woff2",
    "revision": null
  }, {
    "url": "assets/inter-greek-700-normal-BUv2fZ6O.woff",
    "revision": null
  }, {
    "url": "assets/inter-greek-600-normal-plRanbMR.woff2",
    "revision": null
  }, {
    "url": "assets/inter-greek-600-normal-BZpKdvQh.woff",
    "revision": null
  }, {
    "url": "assets/inter-greek-500-normal-Xzm54t5V.woff",
    "revision": null
  }, {
    "url": "assets/inter-greek-500-normal-BIZE56-Y.woff2",
    "revision": null
  }, {
    "url": "assets/inter-greek-400-normal-q2sYcFCs.woff",
    "revision": null
  }, {
    "url": "assets/inter-greek-400-normal-B4URO6DV.woff2",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-ext-700-normal-LO58E6JB.woff",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-ext-700-normal-BjwYoWNd.woff2",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-ext-600-normal-Dfes3d0z.woff2",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-ext-600-normal-Bcila6Z-.woff",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-ext-500-normal-BmqWE9Dz.woff",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-ext-500-normal-B0yAr1jD.woff2",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-ext-400-normal-DQukG94-.woff",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-ext-400-normal-BQZuk6qB.woff2",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-700-normal-DrXBdSj3.woff",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-700-normal-CjBOestx.woff2",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-600-normal-CWCymEST.woff2",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-600-normal-4D_pXhcN.woff",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-500-normal-CxZf_p3X.woff",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-500-normal-BasfLYem.woff2",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-400-normal-obahsSVq.woff2",
    "revision": null
  }, {
    "url": "assets/inter-cyrillic-400-normal-HOLc17fK.woff",
    "revision": null
  }, {
    "url": "assets/index-CiTJhMUN.css",
    "revision": null
  }, {
    "url": "assets/index-BNId36yX.js",
    "revision": null
  }, {
    "url": "assets/aistudio/page30_3609b364.png",
    "revision": null
  }, {
    "url": "assets/aistudio/page29_dba0639b.png",
    "revision": null
  }, {
    "url": "assets/aistudio/page28_36315d3b.png",
    "revision": null
  }, {
    "url": "assets/aistudio/page27_0a3ef546.png",
    "revision": null
  }, {
    "url": "assets/aistudio/page26_50f7e17a.png",
    "revision": null
  }, {
    "url": "assets/aistudio/page25_ae1fc185.png",
    "revision": null
  }, {
    "url": "assets/aistudio/page24_3dad9d06.png",
    "revision": null
  }, {
    "url": "assets/aistudio/page23_9737fc5d.png",
    "revision": null
  }, {
    "url": "assets/aistudio/page22_8a4b146c.png",
    "revision": null
  }, {
    "url": "assets/aistudio/page21_f2520498.png",
    "revision": null
  }, {
    "url": "assets/aistudio/page20_f696bcae.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_f1d11b1b.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_b229b64e.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_aca18687.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_9e26fc4f.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_915600d5.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_85557dd8.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_7ca056fd.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_7450f244.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_655e63d5.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_387190bc.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_11743bb3.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_0d234c34.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_0cdbc3a4.png",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "6b50913130b409ecf2306fc96d7a37e8"
  }, {
    "url": "icon.svg",
    "revision": "dd59ad80e22f058b279c50bd072ed6e4"
  }, {
    "url": "og-cover.png",
    "revision": "cc24ba16414de7c7fa3e2c9510d915a5"
  }, {
    "url": "pwa-192x192.png",
    "revision": "453aa42b35119f695e601f29a5f56a2a"
  }, {
    "url": "pwa-512x512.png",
    "revision": "954da87805573edbb1c38eacfe5a1e3e"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "d7730a5c39c52957158dfaa6d56cbdac"
  }, {
    "url": "manifest.webmanifest",
    "revision": "8d187f2e835d8701fbcafbce4bffcacb"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html"), {
    denylist: [/^\/\.well-known\//]
  }));
  workbox.registerRoute(/^\/(pdfjs|tesseract|tessdata|fonts)\/.*/i, new workbox.CacheFirst({
    "cacheName": "kitabsuno-offline-assets",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 320,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');

}));
