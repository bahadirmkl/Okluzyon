# Oklüzyon — 3B Sanal Artikülatör ve Diş Teması Analizi

Diş hekimleri için tarayıcıda çalışan 3B sanal artikülatör ve oklüzyon analizi uygulaması. Üst ve alt çene 3B mesh modelleri (STL/OBJ/PLY/GLB) üzerinde çene hareketlerini simüle eder, BVH hızlandırmalı temas ve mesafe haritası üretir, sanal aşındırma uygular ve otomatik oklüzyon hizalaması yapar.

| İstirahat Oklüzyonu & Temas Haritası | Yakın Plan Temas Analizi |
|---|---|
| ![Oklüzyon genel görünüm](screenshots/occlusion-rest.png) | ![Oklüzyon yakın plan](screenshots/occlusal-closeup.png) |

| Otomatik Oklüzyon Hizalama | Artikülatör Hareket İzi |
|---|---|
| ![Otomatik hizalama sonucu](screenshots/auto-align-result.png) | ![Artikülatör hareket izi](screenshots/articulator-trail.png) |

---

## Özellikler

- **Artikülatör Kinematiği (`articulatorKinematics.ts`):** Açma/kapama, protrüzyon ve sağ/sol laterotrüzyon hareketlerinin kondil ve Bennett açılarıyla simülasyonu, 3B hareket izi (`motionTrail.ts`) ve dinamik tarama (`pathSweep.ts`).
- **BVH Hızlandırmalı Temas Analizi (`occlusionAnalysis.ts`):** `three-mesh-bvh` ile alt/üst çene mesh'leri arasında işaretli mesafe hesabı, oklüzal temas haritası ve kalıcı 3B ölçüm pimleri (`probePins.ts`).
- **Otomatik Oklüzyon Çözücü (`autoOcclusionSolver.ts`):** Çakışma/penetrasyonu sınırlayarak maksimum interküspidasyon pozisyonunu otomatik hizalayan çözücü.
- **Sanal Aşındırma & Klinik Rapor (`occlusalAdjustment.ts`, `clinicalReport.ts`):** Erken temas bölgelerinde sanal aşındırma simülasyonu ve özet rapor çıktısı.
- **Model İçe/Dışa Aktarım (`modelIO.ts`, `demoModels.ts`):** Yerleşik demo çene modelleriyle anında deneme ve harici 3B dental tarama dosyalarını yükleme.

---

## Teknoloji Yığını

- **Arayüz:** React 19, TypeScript 5.9, Tailwind CSS v4, Vite 8
- **3B Motor & Geometri:** Three.js, React Three Fiber (`@react-three/fiber`), `@react-three/drei`, `three-mesh-bvh`

---

## Kurulum ve Çalıştırma

```bash
npm install
npm run dev
```

Üretim derlemesi ve tip kontrolü:

```bash
npm run typecheck
npm run build
```

---

## Proje Yapısı

```text
src/
├── App.tsx                       # Ana arayüz ve sahne kontrolleri
├── types.ts                      # Çene pozu, model ve ölçüm tipleri
├── components/                   # 3B görüntüleyici ve kontrol panelleri
├── hooks/                        # Analiz ve sahne durum hook'ları
└── engine/
    ├── articulatorKinematics.ts  # Çene/artikülatör kinematik modeli
    ├── autoOcclusionSolver.ts    # Otomatik oklüzyon hizalama çözücüsü
    ├── occlusionAnalysis.ts      # BVH hızlandırmalı temas ve mesafe analizi
    ├── occlusalAdjustment.ts     # Sanal oklüzal aşındırma
    ├── pathSweep.ts              # Dinamik hareket boyunca temas taraması
    ├── motionTrail.ts            # 3B hareket izi görselleştirmesi
    ├── probePins.ts              # 3B mesafe ölçüm pimleri
    ├── clinicalReport.ts         # Analiz özet raporu
    ├── modelIO.ts                # 3B model yükleme/aktarım
    └── demoModels.ts             # Demo çene modelleri
```
