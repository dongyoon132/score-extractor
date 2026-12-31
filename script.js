"use strict";
/* Score Extractor v2026.12.31 — Created by Dongyoon Kim (2026) | https://github.com/dongyoon132/score-extractor */

/* =====================================================================
   1. 요소 참조 및 상태
   ===================================================================== */

const videoFile = document.getElementById("videoFile");
const video = document.getElementById("videoPlayer");
const fileInfo = document.getElementById("fileInfo");
const selectionBox = document.getElementById("selectionBox");
const videoStage = document.getElementById("videoStage");

const pages = document.querySelectorAll(".page");
const stepButtons = document.querySelectorAll(".step");

const startTimeInput = document.getElementById("startTime");
const endTimeInput = document.getElementById("endTime");

const stitchStatus = document.getElementById("stitchStatus");
const stitchButton = document.getElementById("stitchButton");
const pdfPreview = document.getElementById("pdfPreview");
const scoreTitleInput = document.getElementById("scoreTitle");
const linesPerPageSelect = document.getElementById("linesPerPage");
const layoutModeSelect = document.getElementById("layoutMode");
const sensitivityInput = document.getElementById("sensitivity");
const sensitivityValue = document.getElementById("sensitivityValue");
const autoSplitCheckbox = document.getElementById("autoSplit");
const cleanHighlightCheckbox = document.getElementById("cleanHighlight");
const mergeStrictnessSelect = document.getElementById("mergeStrictness");
const keepAllFramesCheckbox = document.getElementById("keepAllFrames");
const toneSelect = document.getElementById("toneSelect");
const redetectButton = document.getElementById("redetectButton");
const detectBadge = document.getElementById("detectBadge");
const detectSummary = document.getElementById("detectSummary");
const lineList = document.getElementById("lineList");
const makePDFButton = document.getElementById("makePDF");

let videoURL = null;
let selectedImages = [];     // { dataURL, timeLabel }
let stitchedGroups = [];     // 이어 붙인 구간 canvas[]
let detectedLines = [];      // 검출된 줄 { canvas, dataURL, barCount, totalBars, sliced, partial, confidence, excluded, order }
let detectInfo = null;       // 검출 요약 정보
let measureResult = null;    // 가로 마디 연결 결과 { rows, master, stats, ... }
let resultMode = "vertical"; // 마지막 분석 방식: "vertical" | "measures" | "strip"
let groupCanvasCache = new WeakMap();
let isStitching = false;
let needsStitch = false;     // 이미지가 바뀌어 다시 연결해야 하는 상태

let isAnalyzing = false;
let stopRequested = false;

let box = {
  x: 10,
  y: 55,
  w: 80,
  h: 30
};

// 영상 비율에 맞춘 가상 무대 비율 (getCropRect 계산용, 화면이 숨겨져 있어도 동작)
let stageAspect = 16 / 9;

const baseDocumentTitle = document.title;

/* =====================================================================
   2. 화면 이동
   ===================================================================== */

function goToPage(number) {
  pages.forEach(page => {
    page.classList.toggle(
      "active",
      page.id === `page${number}`
    );
  });

  stepButtons.forEach(button => {
    button.classList.toggle(
      "active",
      Number(button.dataset.page) === number
    );
  });

  document.getElementById("stepLabel").textContent =
    `${number} / 4`;

  if (number === 2) updateSelectionBox();

  if (number === 4) enterPage4();
}

function enterPage4() {
  if (selectedImages.length === 0) {
    renderPDFPreview();
    return;
  }

  // 이미지가 바뀐 뒤라면 4단계에 들어올 때 자동으로 연결·검출을 실행
  if (needsStitch && !isStitching) {
    stitchImages();
    return;
  }

  renderPDFPreview();
}

stepButtons.forEach(button => {
  button.addEventListener("click", () => {
    const number = Number(button.dataset.page);

    if (number >= 2 && !videoURL) {
      alert("먼저 영상을 업로드해 주세요.");
      return;
    }

    goToPage(number);
  });
});

document.querySelectorAll("[data-back]").forEach(button => {
  button.addEventListener("click", () => {
    goToPage(Number(button.dataset.back));
  });
});

/* =====================================================================
   3. 영상 업로드
   ===================================================================== */

videoFile.addEventListener("change", () => {
  const file = videoFile.files[0];
  if (!file) return;

  if (videoURL) URL.revokeObjectURL(videoURL);

  videoURL = URL.createObjectURL(file);

  video.src = videoURL;
  video.load();

  fileInfo.textContent =
    `파일명: ${file.name} · 용량: ${(file.size / 1024 / 1024).toFixed(1)} MB`;

  document.getElementById("toPage2").disabled = false;
});

video.addEventListener("loadedmetadata", () => {
  endTimeInput.value =
    video.duration.toFixed(1);

  // 영상 비율에 맞춰 선택 무대의 비율을 맞춘다 (세로 영상도 자연스럽게 선택 가능)
  if (video.videoWidth && video.videoHeight) {
    stageAspect = video.videoWidth / video.videoHeight;
    videoStage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    updateSelectionBox();
  }
});

document.getElementById("toPage2").addEventListener("click", () => {
  if (videoURL) goToPage(2);
});

document.getElementById("toPage3").addEventListener("click", () => {
  if (!videoURL) {
    alert("영상을 먼저 업로드해 주세요.");
    return;
  }

  goToPage(3);
});

window.addEventListener("pagehide", () => {
  if (videoURL) {
    URL.revokeObjectURL(videoURL);
    videoURL = null;
  }
});

/* =====================================================================
   4. 악보 영역 드래그 (터치 + 마우스 공용 pointer 이벤트)
   ===================================================================== */

function updateSelectionBox() {
  selectionBox.style.left = `${box.x}%`;
  selectionBox.style.top = `${box.y}%`;
  selectionBox.style.width = `${box.w}%`;
  selectionBox.style.height = `${box.h}%`;
}

let dragMode = null;
let startPointer = null;
let originalBox = null;

selectionBox.addEventListener("pointerdown", event => {
  event.preventDefault();

  dragMode = event.target.classList.contains("resize-handle")
    ? "resize"
    : "move";

  startPointer = {
    x: event.clientX,
    y: event.clientY
  };

  originalBox = { ...box };

  try {
    selectionBox.setPointerCapture(event.pointerId);
  } catch (error) {
    // 일부 구형 브라우저에서는 포인터 캡처를 지원하지 않을 수 있음
  }
});

selectionBox.addEventListener("pointermove", event => {
  if (!dragMode || !startPointer) return;

  const rect = videoStage.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  const dx =
    (event.clientX - startPointer.x) / rect.width * 100;

  const dy =
    (event.clientY - startPointer.y) / rect.height * 100;

  if (dragMode === "move") {
    box.x = Math.max(
      0,
      Math.min(100 - box.w, originalBox.x + dx)
    );

    box.y = Math.max(
      0,
      Math.min(100 - box.h, originalBox.y + dy)
    );
  } else {
    box.w = Math.max(
      10,
      Math.min(100 - box.x, originalBox.w + dx)
    );

    box.h = Math.max(
      8,
      Math.min(100 - box.y, originalBox.h + dy)
    );
  }

  updateSelectionBox();
});

function endDrag() {
  dragMode = null;
  startPointer = null;
  originalBox = null;
}

selectionBox.addEventListener("pointerup", endDrag);
selectionBox.addEventListener("pointercancel", endDrag);

/* =====================================================================
   5. 영상 좌표 계산 및 프레임 캡처
   ===================================================================== */

// box(%)를 영상 원본 픽셀 좌표로 변환
function getCropRect() {
  const stageWidth = 1600;
  const stageHeight = stageWidth / stageAspect;

  const videoWidth = video.videoWidth;
  const videoHeight = video.videoHeight;

  if (!videoWidth || !videoHeight) {
    throw new Error("영상 크기를 확인할 수 없습니다.");
  }

  const scale = Math.min(
    stageWidth / videoWidth,
    stageHeight / videoHeight
  );

  const displayedWidth = videoWidth * scale;
  const displayedHeight = videoHeight * scale;

  const offsetX = (stageWidth - displayedWidth) / 2;
  const offsetY = (stageHeight - displayedHeight) / 2;

  const left = Math.max(
    0,
    box.x / 100 * stageWidth - offsetX
  );

  const top = Math.max(
    0,
    box.y / 100 * stageHeight - offsetY
  );

  const right = Math.min(
    displayedWidth,
    (box.x + box.w) / 100 * stageWidth - offsetX
  );

  const bottom = Math.min(
    displayedHeight,
    (box.y + box.h) / 100 * stageHeight - offsetY
  );

  return {
    x: Math.max(0, left / scale),
    y: Math.max(0, top / scale),
    width: Math.max(0, (right - left) / scale),
    height: Math.max(0, (bottom - top) / scale)
  };
}

// 4K 영상 등에서 메모리를 과도하게 쓰지 않도록 저장 폭 상한
const CAPTURE_MAX_WIDTH = 2400;

let captureCanvas = null;
let captureCtx = null;
let analysisCanvas = null;
let analysisCtx = null;

// 영상 프레임 캡처 (재사용 캔버스로 GC 부담 감소)
function captureFrame() {
  if (
    video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
    !video.videoWidth ||
    video.seeking
  ) {
    return null;
  }

  const crop = getCropRect();

  const x = Math.max(0, Math.floor(crop.x));
  const y = Math.max(0, Math.floor(crop.y));

  const width = Math.min(
    Math.floor(crop.width),
    video.videoWidth - x
  );

  const height = Math.min(
    Math.floor(crop.height),
    video.videoHeight - y
  );

  if (width < 2 || height < 2) return null;

  const scale = Math.min(1, CAPTURE_MAX_WIDTH / width);
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));

  if (!captureCanvas) {
    captureCanvas = document.createElement("canvas");
    captureCtx = captureCanvas.getContext("2d", {
      willReadFrequently: true
    });
  }

  if (!captureCtx) {
    throw new Error("캔버스를 생성하지 못했습니다.");
  }

  if (captureCanvas.width !== outWidth || captureCanvas.height !== outHeight) {
    captureCanvas.width = outWidth;
    captureCanvas.height = outHeight;
  }

  captureCtx.drawImage(
    video,
    x,
    y,
    width,
    height,
    0,
    0,
    outWidth,
    outHeight
  );

  return captureCanvas;
}

// 분석용 축소 이미지 (32×32 '잉크 밝기' 배열)
// R·G·B 중 가장 밝은 값을 쓰기 때문에 노란 재생 하이라이트·파란 커서 같은
// 색깔 배경은 밝게(잉크 아님) 읽힌다 → 하이라이트가 한 마디씩 움직여도
// '화면이 바뀌었다'고 오인하지 않고, 진짜 악보(검은 잉크) 변화만 감지한다.
function getAnalysisData(canvas) {
  if (!analysisCanvas) {
    analysisCanvas = document.createElement("canvas");
    analysisCanvas.width = 32;
    analysisCanvas.height = 32;
    analysisCtx = analysisCanvas.getContext("2d", {
      willReadFrequently: true
    });
  }

  if (!analysisCtx) return null;

  analysisCtx.drawImage(canvas, 0, 0, 32, 32);

  const pixels = analysisCtx.getImageData(0, 0, 32, 32).data;
  const ink = new Float32Array(32 * 32);

  for (let i = 0, g = 0; i < pixels.length; i += 4, g++) {
    ink[g] = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
  }

  return ink;
}

function compareFrames(a, b) {
  if (!a || !b) return 100;

  let total = 0;

  for (let i = 0; i < a.length; i++) {
    total += Math.abs(a[i] - b[i]);
  }

  return total / a.length;
}

/**
 * 영상 페이드 인/아웃 프레임 판별 (순수 함수).
 * 페이드 중에는 화면 내용(마디 배치)은 그대로이고 밝기만 전체적으로
 * prevProfile 의 s배로 어두워지거나(s<1, 페이드 아웃) 밝아진다(s>1, 페이드 인).
 *  - shift: 두 프로필의 평균 절대 차이 (화면이 바뀐 정도)
 *  - scale: prevProfile 에 대한 최소제곱 배율
 *  - residual: scale 배로 맞춘 뒤 남는 차이 (내용 변화가 아니면 거의 0)
 * 내용이 실제로 바뀌면(스크롤·페이지 전환·하이라이트 이동) residual 이 shift 만큼 커진다.
 * 밝기가 거의 그대로(scale ≈ 1)면 페이드가 아니므로 null.
 */
function measureFadeScale(prevProfile, profile) {
  if (!prevProfile || !profile || prevProfile.length !== profile.length || !prevProfile.length) return null;
  let dotPC = 0;
  let dotPP = 0;
  for (let i = 0; i < prevProfile.length; i++) {
    dotPC += prevProfile[i] * profile[i];
    dotPP += prevProfile[i] * prevProfile[i];
  }
  if (dotPP < 1e-6) return null;
  const scale = dotPC / dotPP;
  if (scale < 0 || Math.abs(scale - 1) < 0.015) return null;
  let shift = 0;
  let residual = 0;
  for (let i = 0; i < prevProfile.length; i++) {
    const p = prevProfile[i];
    const q = profile[i];
    shift += Math.abs(q - p);
    residual += Math.abs(q - scale * p);
  }
  shift /= prevProfile.length;
  residual /= prevProfile.length;
  if (shift < 1.5) return null;
  if (residual > Math.max(1.2, shift * 0.35)) return null;
  return { scale, shift, residual };
}

/**
 * 자동 캡처 판정 상태 기계 (순수 함수 — DOM·비디오 접근 없음, 단위 테스트 가능).
 *
 * 프레임마다 잉크 밝기 프로필 차이를 받아서 '지금 장면을 저장할지' 결정한다.
 *  1) 화면이 멈추면 stableRequired 동안 조용해진 뒤 한 번 저장한다.
 *  2) 페이지가 통째로 바뀐 큰 변화(bigChangeThreshold)는 기다리지 않고 바로 저장한다.
 *  3) 스크롤처럼 계속 변하는 동안에도 motionSaveInterval 마다 중간 장면을 저장해
 *     '잠깐 지나가는 마디'를 통째로 건너뛰지 않는다.
 *  4) 아주 천천히 밀리는 화면도 마지막 저장본과의 누적 차이(driftThreshold)로 감지한다.
 *  5) 빠른 점프 스크롤(한 샘플 사이에 잉크 프로필이 fastChangeThreshold 이상 바뀜)은
 *     burstSaveInterval 마다 중간 장면을 저장한다. 실제 악보 영상은 마디가 바뀔 때마다
 *     화면이 0.3~0.5초 사이에 빠르게 미끄러지는데, 스크롤 전후 화면만 저장하면 그 사이에
 *     화면 양끝에만 걸쳐 잘린 마디가 어느 화면에도 온전히 보이지 않아 통째로 빠진다.
 *     밝은 종이 화면(fastScrollMinBrightness 이상)일 때만 저장해, 페이드 인/아웃으로
 *     화면 전체가 어두워지거나 밝아지는 구간을 스크롤로 오인하지 않는다.
 */
function createCaptureSampler(options) {
  const opts = Object.assign({
    changeThreshold: 4.0,
    driftThreshold: 6.0,
    bigChangeThreshold: 14.0,
    stableRequired: 0.35,
    minSaveInterval: 0.3,
    motionSaveInterval: 0.7,
    minSaveDifference: 2.0,
    fastChangeThreshold: 3.0,
    burstSaveInterval: 0.05,
    fastScrollMinBrightness: 180
  }, options || {});

  let prevProfile = null;
  let lastSavedProfile = null;
  let lastChangeTime = 0;
  let lastSavedTime = -999;
  let pending = false;

  function save(time, profile) {
    lastSavedProfile = profile;
    lastSavedTime = time;
  }

  // 잉크 프로필(32×32 잉크 밝기)의 평균 밝기 — 종이(밝은 화면)인지 판별
  function profileBrightness(profile) {
    if (!profile || !profile.length) return 0;
    let sum = 0;
    for (let i = 0; i < profile.length; i++) sum += profile[i];
    return sum / profile.length;
  }

  function push(time, profile) {
    if (!prevProfile) {
      prevProfile = profile;
      lastChangeTime = time;
      pending = true;
      return { save: false, reason: "first" };
    }

    const d = compareFrames(prevProfile, profile);
    const drift = compareFrames(lastSavedProfile, profile);

    // 페이드 인/아웃: 화면 내용은 그대로인데 밝기만 전체적으로 어두워지거나 밝아지는 중.
    // 이런 프레임을 저장하면 같은 화면이 여러 번 찍히고, 어두운 종이 탓에 다음 비교도 깨진다.
    // (다크 테마 악보는 밝기가 낮아도 고르게 유지되고 내용이 바뀌므로 여기 걸리지 않는다)
    if (measureFadeScale(prevProfile, profile)) {
      prevProfile = profile;
      return { save: false, reason: "fade" };
    }

    const changed = d >= opts.changeThreshold || drift >= opts.driftThreshold;
    prevProfile = profile;

    if (changed) {
      lastChangeTime = time;
      pending = true;
    }

    const sinceSaved = time - lastSavedTime;
    const quiet = time - lastChangeTime;

    // 페이지 전환처럼 큰 변화는 기다리지 않고 바로 저장
    if (changed && d >= opts.bigChangeThreshold && sinceSaved >= opts.minSaveInterval && drift >= opts.minSaveDifference) {
      save(time, profile);
      return { save: true, reason: "big-change" };
    }

    // 빠른 점프 스크롤: 화면이 한 샘플 사이에 크게 움직이면 짧은 간격으로 중간 장면을
    // 계속 저장해, 스크롤 사이에 양끝으로만 스쳐 잘린 마디가 빠지지 않게 한다.
    if (
      d >= opts.fastChangeThreshold &&
      sinceSaved >= opts.burstSaveInterval &&
      drift >= opts.minSaveDifference &&
      profileBrightness(profile) >= opts.fastScrollMinBrightness
    ) {
      save(time, profile);
      return { save: true, reason: "fast-scroll" };
    }

    if (pending && quiet >= opts.stableRequired) {
      if (drift >= opts.minSaveDifference && sinceSaved >= opts.minSaveInterval) {
        save(time, profile);
        pending = false;
        return { save: true, reason: "stable" };
      }
      pending = false;
      return { save: false, reason: "stable-same" };
    }

    // 계속 움직이는 중(스크롤 등): 저장 간격이 너무 벌어지면 중간 장면이라도 저장
    if (changed && quiet < opts.stableRequired && sinceSaved >= opts.motionSaveInterval && drift >= opts.minSaveDifference) {
      save(time, profile);
      return { save: true, reason: "motion" };
    }

    return { save: false, reason: "wait" };
  }

  // 분석 종료(또는 사용자가 중지)했을 때 마지막으로 보고 있던 장면 저장 판정
  function flush(time, profile) {
    // 마지막 장면이 페이드 아웃/인 중이면 저장하지 않는다 (저장된 깨끗한 장면을 유지)
    if (lastSavedProfile && measureFadeScale(lastSavedProfile, profile)) {
      return { save: false, reason: "fade" };
    }
    if (compareFrames(lastSavedProfile, profile) >= opts.minSaveDifference) {
      save(time, profile);
      return { save: true, reason: "final" };
    }
    return { save: false, reason: "final-same" };
  }

  return { push, flush };
}

function updateProgress(percent, status, detail) {
  document.getElementById("progressBar").style.width =
    `${Math.max(0, Math.min(100, percent))}%`;

  document.getElementById("progressPercent").textContent =
    `${Math.round(percent)}%`;

  document.getElementById("analysisStatus").textContent = status;
  document.getElementById("analysisDetail").textContent = detail;
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function moveToStart(time) {
  if (Math.abs(video.currentTime - time) < 0.05) return;

  await new Promise((resolve, reject) => {
    let finished = false;

    const cleanup = () => {
      video.removeEventListener("seeked", onSeeked);
      clearTimeout(timeout);
    };

    const onSeeked = () => {
      if (finished) return;

      finished = true;
      cleanup();
      resolve();
    };

    const timeout = setTimeout(() => {
      if (finished) return;

      finished = true;
      cleanup();

      reject(new Error("시작 위치로 이동하지 못했습니다."));
    }, 15000);

    video.addEventListener("seeked", onSeeked);
    video.currentTime = time;
  });
}

/* =====================================================================
   6. 자동 영상 분석 (화면 변화 감지 캡처)
   ===================================================================== */

async function analyzeVideo() {
  if (isAnalyzing) return;

  if (
    !videoURL ||
    video.readyState < HTMLMediaElement.HAVE_METADATA ||
    !video.videoWidth ||
    !Number.isFinite(video.duration)
  ) {
    alert("영상이 아직 준비되지 않았습니다.");
    return;
  }

  const start = Math.max(
    0,
    Number(startTimeInput.value) || 0
  );

  const requestedEnd =
    Number(endTimeInput.value) ||
    video.duration;

  const end = Math.min(video.duration, requestedEnd);

  if (start >= end) {
    alert("종료 시간은 시작 시간보다 커야 합니다.");
    return;
  }

  isAnalyzing = true;
  stopRequested = false;

  document.getElementById("startAnalysis").disabled = true;
  document.getElementById("stopAnalysis").disabled = false;

  const previousMuted = video.muted;
  const previousRate = video.playbackRate || 1;

  try {
    video.pause();

    await moveToStart(start);

    video.muted = true;

    try { video.playbackRate = 1; } catch (error) {}

    const sampler = createCaptureSampler({
      changeThreshold: 4.0,
      driftThreshold: 6.0,
      bigChangeThreshold: 14.0,
      stableRequired: 0.35,
      minSaveInterval: 0.3,
      motionSaveInterval: 0.7,
      minSaveDifference: 2.0,
      fastChangeThreshold: 3.0,
      burstSaveInterval: 0.05,
      fastScrollMinBrightness: 180
    });

    let sampling = true;
    let lastSampleAt = 0;
    let lastSeenTime = video.currentTime;
    let lastAdvanceAt = Date.now();

    const saveFrame = (canvas, time, reason) => {
      addImage(
        canvas.toDataURL("image/jpeg", 0.95),
        `${time.toFixed(1)}초`
      );
      console.log(`[자동 추출] ${time.toFixed(1)}초 장면 저장 (${reason})`);
    };

    const processCurrentFrame = time => {
      if (
        video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
        video.seeking
      ) {
        return "skip";
      }

      const canvas = captureFrame();
      if (!canvas) return "skip";

      const profile = getAnalysisData(canvas);
      if (!profile) return "skip";

      const decision = sampler.push(time, profile);

      if (decision.save) saveFrame(canvas, time, decision.reason);

      return decision.reason;
    };

    // 브라우저가 지원하면 requestVideoFrameCallback으로 실제 표시되는 모든
    // 비디오 프레임 시점에 맞춰 샘플링한다(1배속 재생 중에도 빠른 화면 전환을 놓치지 않음).
    const useVideoFrameCallback =
      typeof video.requestVideoFrameCallback === "function";
    let frameCallbackHandle = null;

    const onVideoFrame = (now, metadata) => {
      if (!sampling) return;

      try {
        const mediaTime = metadata && Number.isFinite(metadata.mediaTime)
          ? metadata.mediaTime
          : video.currentTime;
        const clock = Date.now();

        // 24~30fps 영상의 모든 프레임을 샘플링하도록 간격을 30ms 로 둔다
        // (40ms 면 24fps 프레임 간격 41.7ms 와 거의 같아 시계 흔들림에 한 프레임씩 건너뛴다).
        if (clock - lastSampleAt >= 30) {
          lastSampleAt = clock;
          processCurrentFrame(mediaTime);
        }
      } catch (error) {
        console.error(error);
      }

      if (sampling && mediaTimeInRange(metadata) && !stopRequested && !video.ended) {
        frameCallbackHandle = video.requestVideoFrameCallback(onVideoFrame);
      }
    };

    const mediaTimeInRange = metadata => {
      const mediaTime = metadata && Number.isFinite(metadata.mediaTime)
        ? metadata.mediaTime
        : video.currentTime;
      return mediaTime < end;
    };

    if (useVideoFrameCallback) {
      frameCallbackHandle = video.requestVideoFrameCallback(onVideoFrame);
    }

    await video.play();

    while (
      !stopRequested &&
      video.currentTime < end &&
      !video.ended
    ) {
      await wait(useVideoFrameCallback ? 120 : 80);

      if (!useVideoFrameCallback) {
        // rVFC가 없는 브라우저: 일정 간격으로 직접 샘플링
        processCurrentFrame(video.currentTime);
      } else if (Date.now() - lastSampleAt > 300) {
        // rVFC가 잠시 끊긴 경우(정지 화면 등)를 대비한 폴백 샘플링
        processCurrentFrame(video.currentTime);
      }

      if (video.currentTime !== lastSeenTime) {
        lastSeenTime = video.currentTime;
        lastAdvanceAt = Date.now();
      } else if (Date.now() - lastAdvanceAt > 8000 && (video.paused || video.ended)) {
        throw new Error("영상 재생이 멈춰 분석을 종료했습니다. 화면을 켠 상태로 다시 시도해 주세요.");
      }

      const progress =
        ((video.currentTime - start) / (end - start)) * 100;

      updateProgress(
        progress,
        "영상 분석 중",
        `${video.currentTime.toFixed(1)}초 / ${end.toFixed(1)}초 · 추출 ${selectedImages.length}장`
      );
    }

    sampling = false;

    if (
      frameCallbackHandle !== null &&
      typeof video.cancelVideoFrameCallback === "function"
    ) {
      try { video.cancelVideoFrameCallback(frameCallbackHandle); } catch (error) {}
    }

    // 영상 끝/중지 시 보고 있던 마지막 장면도 빠뜨리지 않고 저장한다
    const finalCanvas = captureFrame();

    if (finalCanvas) {
      const finalData = getAnalysisData(finalCanvas);
      const finalTime = Math.min(video.currentTime, end);
      const finalDecision = sampler.flush(finalTime, finalData);

      if (finalDecision.save) {
        saveFrame(finalCanvas, finalTime, finalDecision.reason);
      }
    }

    if (!stopRequested) {
      updateProgress(
        100,
        "분석 완료",
        `총 ${selectedImages.length}장의 이미지가 추출되었습니다.`
      );
    } else {
      updateProgress(
        0,
        "분석 중지",
        `현재까지 ${selectedImages.length}장이 추출되었습니다.`
      );
    }
  } catch (error) {
    console.error(error);

    updateProgress(0, "분석 오류", error.message);

    alert("영상 분석 오류: " + error.message);
  } finally {
    video.pause();
    video.muted = previousMuted;
    try { video.playbackRate = previousRate; } catch (error) {}

    isAnalyzing = false;

    document.getElementById("startAnalysis").disabled = false;
    document.getElementById("stopAnalysis").disabled = true;
  }
}

document.getElementById("startAnalysis").addEventListener(
  "click",
  analyzeVideo
);

document.getElementById("stopAnalysis").addEventListener(
  "click",
  () => {
    stopRequested = true;
  }
);

/* =====================================================================
   7. 추출 이미지 목록 (추가 · 삭제 · 순서 조정)
   ===================================================================== */

function updateImageCount() {
  document.getElementById("imageCount").textContent =
    `${selectedImages.length}장`;
}

function appendImageCard(item, index) {
  const list = document.getElementById("imageList");

  const card = document.createElement("div");
  card.className = "image-card";

  const img = document.createElement("img");
  img.src = item.dataURL;
  img.alt = `추출된 악보 ${index + 1}`;
  img.decoding = "async";

  const meta = document.createElement("div");
  meta.className = "image-meta";

  const label = document.createElement("span");
  label.textContent = `${index + 1}번 · ${item.timeLabel}`;

  const actions = document.createElement("div");
  actions.className = "image-actions";

  const moveLeft = document.createElement("button");
  moveLeft.type = "button";
  moveLeft.className = "icon";
  moveLeft.textContent = "◀";
  moveLeft.title = "앞 순서로 이동";
  moveLeft.disabled = index === 0;
  moveLeft.addEventListener("click", () => moveImage(item, -1));

  const moveRight = document.createElement("button");
  moveRight.type = "button";
  moveRight.className = "icon";
  moveRight.textContent = "▶";
  moveRight.title = "뒤 순서로 이동";
  moveRight.disabled = index === selectedImages.length - 1;
  moveRight.addEventListener("click", () => moveImage(item, 1));

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove";
  remove.textContent = "삭제";
  remove.addEventListener("click", () => removeImage(item));

  actions.append(moveLeft, moveRight, remove);
  meta.append(label, actions);
  card.append(img, meta);
  list.append(card);
}

function renderImageList() {
  const list = document.getElementById("imageList");

  list.innerHTML = "";

  selectedImages.forEach((item, index) => {
    appendImageCard(item, index);
  });

  updateImageCount();
}

// 이미지가 바뀌면 이어 붙이기·검출 결과를 무효화
function invalidateStitch() {
  stitchedGroups = [];
  detectedLines = [];
  detectInfo = null;
  measureResult = null;
  groupCanvasCache = new WeakMap();
  needsStitch = true;

  stitchStatus.textContent =
    "이미지가 바뀌었습니다. 다시 '중복 제거 및 악보 연결'을 실행해 주세요.";

  updateDetectUI();
}

function addImage(dataURL, timeLabel) {
  const item = { dataURL, timeLabel };

  selectedImages.push(item);

  appendImageCard(item, selectedImages.length - 1);
  updateImageCount();

  invalidateStitch();
}

function removeImage(item) {
  const index = selectedImages.indexOf(item);
  if (index < 0) return;

  selectedImages.splice(index, 1);

  renderImageList();
  invalidateStitch();
}

function moveImage(item, direction) {
  const index = selectedImages.indexOf(item);
  const target = index + direction;

  if (index < 0 || target < 0 || target >= selectedImages.length) return;

  const tmp = selectedImages[index];
  selectedImages[index] = selectedImages[target];
  selectedImages[target] = tmp;

  renderImageList();
  invalidateStitch();
}

// 직접 이미지 추가
document.getElementById("addImages").addEventListener("click", () => {
  document.getElementById("extraImages").click();
});

document.getElementById("extraImages").addEventListener("change", event => {
  const files = Array.from(event.target.files);

  files.forEach(file => {
    const reader = new FileReader();

    reader.onload = () => {
      addImage(reader.result, "직접 추가");
    };

    reader.readAsDataURL(file);
  });

  event.target.value = "";
});

/* =====================================================================
   8. 겹침 분석 · 중복 제거 · 세로 이어 붙이기
   ===================================================================== */

function loadImage(dataURL) {
  return new Promise((resolve, reject) => {
    const image = new Image();

    image.onload = () => resolve(image);
    image.onerror = () => reject(
      new Error("이미지를 읽지 못했습니다.")
    );

    image.src = dataURL;
  });
}

// 이미지 축소 및 비교용 데이터 (흑백 배열·잉크 마스크를 미리 계산해 둠)
function createSmallCanvas(image, width = 240) {
  const height = Math.max(
    1,
    Math.round(image.height * width / image.width)
  );

  const canvas = document.createElement("canvas");

  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d", {
    willReadFrequently: true
  });

  ctx.drawImage(image, 0, 0, width, height);

  const pixels = ctx.getImageData(0, 0, width, height).data;
  const count = width * height;
  const gray = new Uint8Array(count);
  const ink = new Uint8Array(count);

  for (let i = 0, p = 0; i < count; i++, p += 4) {
    const g = (pixels[p] + pixels[p + 1] + pixels[p + 2]) / 3;
    gray[i] = g;
    ink[i] = g < OVERLAP_INK_LEVEL ? 1 : 0;
  }

  return {
    canvas,
    width,
    height,
    gray,
    ink
  };
}

// 잉크(어두운 픽셀) 판정 기준 밝기
const OVERLAP_INK_LEVEL = 170;

// 두 이미지의 세로 겹침 정도 분석 (a의 아래쪽 = b의 위쪽)
// 흰 종이끼리 비교한 픽셀은 계산에서 제외해, 빈 구간끼리 우연히 일치하는
// 엉뚱한 겹침이 낮은 점수를 받지 않도록 한다.
function compareOverlap(a, b, overlapHeight) {
  const width = a.width;
  const startA = a.height - overlapHeight;

  let total = 0;
  let inkCount = 0;
  let matchedInk = 0;
  let sampled = 0;

  for (let y = 0; y < overlapHeight; y += 2) {
    const rowA = (startA + y) * width;
    const rowB = y * width;

    for (let x = 0; x < width; x += 2) {
      sampled++;

      const aInk = a.ink[rowA + x];
      const bInk = b.ink[rowB + x];

      // 둘 다 흰 종이인 픽셀은 비교하지 않음
      if (!aInk && !bInk) continue;

      total += Math.abs(a.gray[rowA + x] - b.gray[rowB + x]);
      inkCount++;
      if (aInk && bInk) matchedInk++;
    }
  }

  // 잉크가 거의 없는 구간은 일치 여부를 판단할 수 없음
  if (inkCount < Math.max(24, sampled * 0.01)) {
    return { score: Infinity, inkCount, matchedInk };
  }

  return {
    score: total / inkCount,
    inkCount,
    matchedInk
  };
}

// 가장 유사한 겹침 영역 찾기
// 1px 간격으로 모든 겹침 높이를 훑고,
// 점수가 거의 같으면 겹쳐진 잉크(음표·오선)가 가장 많은 높이를 고른다.
function findBestOverlap(a, b) {
  const maxHeight = Math.min(a.height, b.height);

  if (maxHeight < 8) return { score: Infinity, height: 0 };

  const minOverlap = Math.max(2, Math.floor(maxHeight * 0.03));
  const maxOverlap = Math.floor(maxHeight * 0.92);

  let bestScore = Infinity;
  const near = [];

  for (let height = minOverlap; height <= maxOverlap; height++) {
    const result = compareOverlap(a, b, height);

    if (!Number.isFinite(result.score)) continue;

    if (result.score < bestScore) {
      bestScore = result.score;
      near.length = 0;
    }

    if (result.score <= bestScore + 3) {
      near.push({
        height,
        score: result.score,
        matchedInk: result.matchedInk
      });
    }
  }

  let chosen = null;

  for (const candidate of near) {
    if (candidate.score > bestScore + 3) continue;

    if (
      !chosen ||
      candidate.matchedInk > chosen.matchedInk ||
      (candidate.matchedInk === chosen.matchedInk && candidate.score < chosen.score)
    ) {
      chosen = candidate;
    }
  }

  return chosen || { score: Infinity, height: 0 };
}

// 겹침으로 인정할 잉크 픽셀 평균 밝기 차이 상한 (낮을수록 엄격)
const OVERLAP_SCORE_THRESHOLD = 45;

// 세로 스크롤 악보: 프레임 겹침을 분석해 세로로 이어 붙인 구간(canvas)을 만든다
async function buildVerticalGroups(loadedImages) {
  const groups = [];
  let currentGroup = [];
  let previousSmall = null;

  for (let i = 0; i < loadedImages.length; i++) {
    const image = loadedImages[i];
    const small = createSmallCanvas(image);

    if (!previousSmall) {
      currentGroup.push({
        image,
        small,
        overlap: 0
      });

      previousSmall = small;
      continue;
    }

    const best = findBestOverlap(previousSmall, small);

    // 겹침 신뢰도가 낮으면 별도 악보 구간으로 분리
    if (best.score > OVERLAP_SCORE_THRESHOLD || best.height <= 0) {
      groups.push(currentGroup);

      currentGroup = [{
        image,
        small,
        overlap: 0
      }];
    } else {
      currentGroup.push({
        image,
        small,
        overlap: best.height
      });
    }

    previousSmall = small;
  }

  if (currentGroup.length) {
    groups.push(currentGroup);
  }

  const canvases = [];

  for (const group of groups) {
    const first = group[0].image;

    let maxWidth = first.width;
    let totalHeight = first.height;

    // small 캔버스에서 잰 겹침 높이를 각 이미지의 실제 픽셀 높이로 환산
    const overlaps = [0];

    for (let i = 1; i < group.length; i++) {
      const item = group[i];

      const overlapPx = Math.round(
        item.overlap * (item.image.height / item.small.height)
      );

      const clamped = Math.max(
        0,
        Math.min(item.image.height - 1, overlapPx)
      );

      overlaps.push(clamped);
      maxWidth = Math.max(maxWidth, item.image.width);
      totalHeight += item.image.height - clamped;
    }

    const canvas = document.createElement("canvas");

    canvas.width = Math.max(1, maxWidth);
    canvas.height = Math.max(1, totalHeight);

    const ctx = canvas.getContext("2d");

    if (!ctx) throw new Error("캔버스를 생성하지 못했습니다.");

    ctx.drawImage(first, 0, 0);

    let y = first.height;

    for (let i = 1; i < group.length; i++) {
      const item = group[i];
      const overlapPx = overlaps[i];
      const sourceHeight = item.image.height - overlapPx;

      if (sourceHeight <= 0) continue;

      ctx.drawImage(
        item.image,
        0,
        overlapPx,
        item.image.width,
        sourceHeight,
        0,
        y,
        item.image.width,
        sourceHeight
      );

      y += sourceHeight;
    }

    canvases.push(canvas);
  }

  stitchedGroups = canvases;
  return canvases;
}

/* =====================================================================
   8-B. 가로 마디 연결 파이프라인 (기타 TAB · 가로 스크롤 악보용)
   ---------------------------------------------------------------------
   프레임마다 오선(6줄 TAB / 5줄 표준)과 마디선을 찾아 마디 단위로 자르고,
   색깔 재생 하이라이트를 걷어낸 '깨끗한 흑백' 마디 이미지로 만든 뒤,
   앞 프레임과 겹치는 마디는 건너뛰며 고유 마디 순서대로 이어 붙인다.
   같은 마디가 하이라이트 사본과 깨끗한 사본으로 모두 있으면 깨끗한 쪽을 남긴다.
   마지막에는 한 줄 4마디씩 줄(Row) 이미지로 묶어 기존 A4 4줄 배치에 넘긴다.
   ===================================================================== */

function getImagePixelData(image, maxWidth) {
  const scale = Math.min(1, maxWidth / Math.max(1, image.width));
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("캔버스를 생성하지 못했습니다.");

  ctx.drawImage(image, 0, 0, w, h);

  return {
    width: w,
    height: h,
    data: ctx.getImageData(0, 0, w, h).data
  };
}

function rgbaToCanvas(width, height, rgba) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  if (typeof ctx.createImageData === "function") {
    const imageData = ctx.createImageData(width, height);
    imageData.data.set(rgba);
    ctx.putImageData(imageData, 0, 0);
  } else if (typeof ImageData !== "undefined") {
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  } else {
    return null;
  }

  return canvas;
}

async function runMeasurePipeline(loadedImages, options) {
  const opts = options || {};
  const sensitivity = Number(sensitivityInput.value) || 50;
  const clean = cleanHighlightCheckbox ? cleanHighlightCheckbox.checked !== false : true;
  const detectOpts = { sensitivity, autoSplit: true };
  const keepAll = keepAllFramesCheckbox ? keepAllFramesCheckbox.checked === true : false;
  const presetName = mergeStrictnessSelect ? mergeStrictnessSelect.value : "safe";
  const matchPreset = MEASURE_MATCH_PRESETS[presetName] || MEASURE_MATCH_PRESETS.safe;

  // 1단계: 프레임별로 오선·마디선만 분석한다 (큰 픽셀 버퍼는 프레임마다 바로 버려 메모리를 아낀다)
  const frames = [];
  let totalSystems = 0;
  let partialSkipped = 0;

  for (let i = 0; i < loadedImages.length; i++) {
    const image = loadedImages[i];
    const src = getImagePixelData(image, CAPTURE_MAX_WIDTH);
    const srcW = src.width;
    const srcH = src.height;

    const workWidth = Math.max(1, Math.min(DETECT_MAX_WIDTH, srcW));
    const workHeight = Math.max(1, Math.round(srcH * (workWidth / srcW)));

    const workRgba = (workWidth === srcW && workHeight === srcH)
      ? src.data
      : resizeRgbaBox(src.data, srcW, srcH, workWidth, workHeight);

    const analysis = analyzeScorePixels(workWidth, workHeight, workRgba, detectOpts);

    // 프레임 평균 밝기 (R·G·B 최댓값 기준, 7픽셀 간격 표본) — 페이드 인/아웃 프레임 판별용
    let brightSum = 0;
    let brightCount = 0;
    for (let p = 0; p + 2 < workRgba.length; p += 28) {
      const r = workRgba[p], g = workRgba[p + 1], b = workRgba[p + 2];
      brightSum += r > g ? (r > b ? r : b) : (g > b ? g : b);
      brightCount++;
    }
    const brightness = brightCount > 0 ? brightSum / brightCount : 0;

    frames.push({
      index: i,
      srcW,
      srcH,
      workWidth,
      workHeight,
      aspect: srcW / Math.max(1, srcH),
      brightness,
      analysis
    });

    totalSystems += analysis.summary.systems;
    for (const m of analysis.measures) {
      if (!m.complete) partialSkipped++;
    }

    if (loadedImages.length > 3 && (i % 2) === 1) await wait(0);
  }

  const okFrames = frames.filter(f => f.analysis.summary.systems >= 1);

  if (okFrames.length === 0) {
    return { ok: false, reason: "오선(가로줄)을 찾지 못했습니다." };
  }

  // 자동 모드: 가로로 긴 '한 줄 스트립' 프레임일 때만 가로 마디 연결을 시도한다.
  // 세로로 여러 줄이 들어 있는 프레임(세로 스크롤 악보)이면 기존 세로 이어 붙이기로 간다.
  if (opts.mode === "auto") {
    let singleCount = 0;
    let nonGrand = 0;

    for (const f of okFrames) {
      if (f.analysis.summary.systems === 1) singleCount++;
      const first = f.analysis.systems[0];
      if (first && first.staffType !== "grand") nonGrand++;
    }

    const medianAspect = detectMedian(frames.map(f => f.aspect));
    const singleRatio = singleCount / frames.length;

    if (!(singleRatio >= 0.7 && medianAspect >= 1.8 && nonGrand >= okFrames.length * 0.6)) {
      return { ok: false, reason: "세로 악보 형식" };
    }
  }

  // 2단계: 프레임별 완성 마디를 표준 크기(오선 간격·위치 고정)로 잘라 넣는다
  const frameLists = [];

  for (const f of frames) {
    const list = [];

    if (f.analysis.summary.completeMeasures > 0) {
      const image = loadedImages[f.index];
      const src = getImagePixelData(image, CAPTURE_MAX_WIDTH);
      const ink = buildFrameInkArrays(src.width, src.height, src.data);
      const kx = src.width / f.workWidth;
      const ky = src.height / f.workHeight;

      for (const m of f.analysis.measures) {
        if (!m.complete) continue;

        const geom = {
          x: m.x * kx,
          y: m.y * ky,
          w: m.w * kx,
          h: m.h * ky,
          staffTop: m.staffTop * ky,
          lineSpacing: m.lineSpacing * ky,
          playerCursorCols: (m.playerCursorCols || []).map(c => [c[0] * kx, c[1] * kx])
        };

        const canon = buildCanonicalMeasure(src.width, src.height, src.data, geom, {
          clean,
          paper: f.analysis.paper,
          inkArrays: ink
        });

        canon.signature = computeMeasureSignature(canon);
        canon.frameIndex = f.index;
        canon.systemIndex = m.systemIndex;
        canon.measureIndex = m.measureIndex;
        canon.staffType = m.staffType;
        canon.lineCount = m.lineCount;

        list.push(canon);
      }
    }

    frameLists.push(list);
    if (frames.length > 3) await wait(0);
  }

  // 겹치는 마디는 빼고 고유 마디 순서로 이어 붙이기 (+ 깨끗한 사본 고르기)
  // - 다른 시간대의 반복 마디는 지우지 않고, 직전 프레임과의 같은 화면/스크롤 겹침만 합친다.
  const assembled = assembleMeasureSequence(frameLists, Object.assign(
    {
      duplicateThreshold: MEASURE_DUPLICATE_THRESHOLD,
      keepAll,
      frameBrightness: frames.map(f => f.brightness)
    },
    matchPreset
  ));

  if (assembled.master.length === 0) {
    return { ok: false, reason: "완성된 마디를 찾지 못했습니다." };
  }

  const rows = buildMeasureRows(assembled.master, 4);

  return {
    ok: true,
    rows,
    master: assembled.master,
    stats: assembled.stats,
    frames: frames.length,
    systems: totalSystems,
    partialSkipped
  };
}

function applyMeasureResult(result) {
  measureResult = result;
  stitchedGroups = [];

  const lines = [];

  for (const row of result.rows) {
    const canvas = rgbaToCanvas(row.width, row.height, row.rgba);
    if (!canvas) continue;

    lines.push({
      canvas,
      dataURL: null,
      order: lines.length + 1,
      groupIndex: 0,
      barCount: row.measureCount,
      totalBars: result.master.length,
      sliced: false,
      partial: false,
      confidence: "high",
      widthFraction: 1,
      excluded: false,
      measureStart: row.measureIndices[0] + 1,
      measureEnd: row.measureIndices[row.measureIndices.length - 1] + 1
    });
  }

  detectedLines = lines;
  detectInfo = {
    mode: "measures",
    systems: result.systems,
    dropped: result.partialSkipped,
    failed: [],
    total: lines.length,
    high: lines.length,
    medium: 0,
    low: 0,
    sliced: 0,
    maxFraction: 1,
    rows: lines.length,
    uniqueMeasures: result.master.length,
    stats: result.stats,
    partialSkipped: result.partialSkipped,
    framesAnalyzed: result.frames
  };
  resultMode = "measures";
}

async function stitchImages() {
  if (isStitching) return;

  if (selectedImages.length === 0) {
    alert("먼저 이미지를 추출해 주세요.");
    return;
  }

  isStitching = true;
  stitchButton.disabled = true;
  stitchStatus.textContent = "이미지 분석 중...";

  try {
    const loadedImages = [];

    for (const item of selectedImages) {
      loadedImages.push(await loadImage(item.dataURL));
    }

    const mode = getLayoutMode();

    // 원본 이어 붙인 이미지 그대로: 겹침 분석만 하고 오선 검출은 하지 않는다
    if (mode === "strip") {
      await buildVerticalGroups(loadedImages);
      measureResult = null;
      detectedLines = [];
      detectInfo = null;
      resultMode = "strip";
      needsStitch = false;
      groupCanvasCache = new WeakMap();

      stitchStatus.textContent =
        `완료: ${selectedImages.length}장 분석 · ${stitchedGroups.length}개 원본 구간`;

      updateDetectUI();
      renderPDFPreview();
      return;
    }

    // 자동 / 가로 마디 연결 모드: 가로 스트립 악보면 마디 단위로 재구성
    if (mode === "auto" || mode === "measure") {
      const res = await runMeasurePipeline(loadedImages, { mode });

      if (res.ok) {
        applyMeasureResult(res);
        stitchedGroups = [];
        needsStitch = false;
        groupCanvasCache = new WeakMap();

        const st = res.stats;

        stitchStatus.textContent =
          `완료: ${selectedImages.length}장 분석 · 가로 마디 ${res.master.length}개 연결` +
          ` (중복 마디 ${st.duplicatesRemoved}개 제거 · 재생 하이라이트 정리 ${st.cleanedHighlightMeasures}개)` +
          ` · ${res.rows.length}줄`;

        updateDetectUI();
        renderPDFPreview();
        return;
      }
    }

    // 세로 악보(겹침 이어 붙이기) + 오선 검출
    await buildVerticalGroups(loadedImages);
    measureResult = null;
    groupCanvasCache = new WeakMap();
    needsStitch = false;

    await runDetection();

    stitchStatus.textContent =
      `완료: ${selectedImages.length}장 분석 · ${stitchedGroups.length}개 악보 구간 · ${detectedLines.length}줄 검출`;

  } catch (error) {
    console.error(error);

    stitchStatus.textContent = "연결 분석에 실패했습니다.";

    alert("이미지 연결 오류: " + error.message);
  } finally {
    isStitching = false;
    stitchButton.disabled = false;
  }
}

stitchButton.addEventListener("click", stitchImages);

/* =====================================================================
   9. DETECTION CORE — 오선(줄) 검출 · 마디선 검출 · 4마디 분할
   순수 함수만 모아 둔 구역(DOM 접근 없음). Node 단위 테스트로 검증한다.
   ---------------------------------------------------------------------
   동작 순서
   1) Otsu 임계값으로 흑백 이진화 (민감도 슬라이더로 보정)
   2) 행별 '가장 긴 연속 어두운 구간'이 긴 행 = 오선(가로줄) 후보
   3) 오선 간격 s를 추정해 5줄 단위 오선 그룹 → 한 줄(시스템)로 묶음
      (그랜드 스태프처럼 두 오선이 가까우면 한 줄로 유지)
   4) 시스템 위~아래를 세로로 꽉 채운 열 = 마디선 후보
      (음표 기둥은 위/아래로 튀어나온 길이로 걸러냄)
   5) 마디 수가 4를 넘고 마디선이 확실하면 4마디씩 잘라 여러 줄로 분할,
      확신이 없으면 자르지 않고 그대로 둠 (신뢰도 표시)
   ===================================================================== */

const DETECT_DEFAULTS = {
  sensitivity: 50,
  autoSplit: true,
  aboveLines: 4.2,
  belowLines: 2.6
};

// 가로 마디 연결(한 줄 4마디) 결과물의 표준 크기 — 모든 마디·줄이 같은 기준을 쓴다
const MEASURE_LINE_PX = 24;                                    // 오선 한 칸(줄 간격) 출력 px
const MEASURE_TOP_PAD = Math.round(4.2 * MEASURE_LINE_PX);       // 오선 위 코드 기호·템포 자리
const MEASURE_BOTTOM_PAD = Math.round(2.6 * MEASURE_LINE_PX);    // 오선 아래 가사·라벨 자리
const MEASURE_MAX_LINES = 6;                                     // 기타 TAB 6줄 기준
const MEASURE_CANON_H = MEASURE_TOP_PAD + (MEASURE_MAX_LINES - 1) * MEASURE_LINE_PX + MEASURE_BOTTOM_PAD;
const MEASURE_MAX_WIDTH = 2600;
const MEASURE_SIG_W = 112;
const MEASURE_SIG_H = 36;
const MEASURE_FINE_W = 224;
// 세로 격자도 144칸(약 2px)으로 촘촘하게: 작은 프렛 숫자 하나(2↔3, 0↔8)의 차이까지
// 노이즈와 구분하려면 세로 방향 해상도가 필요하다 (72칸이면 글자가 뭉개졌다).
const MEASURE_FINE_H = 144;
const MEASURE_FINE_BLOCK = 4;
const MEASURE_DUPLICATE_THRESHOLD = 0.85;
const MEASURE_BLANK_ENERGY = 0.35;

// 마디 동일 판정: 실제 영상 캡처의 미세 흔들림(마디선 1~3px 검출 오차, 폭 ±4~8% 변동,
// H.264/JPEG 압축 잡음, 커서·하이라이트 잔상)을 견디도록
//  ① 마디 폭·오선 간격을 표준 좌표로 정규화 → ② 미세 격자로 대략 정렬(±4×±2칸)
//  → ③ 표준 해상도(1px)에서 정수·0.5px 단위 미세 정렬 → ④ 8×8px 블록별 잉크 차이.
// 잡음은 어디에나 넓게 퍼지고(비율 작음), 진짜 다른 숫자·코드는 한곳에 뚜렷하게 몰린다(strongCount·maxBlock 큼).
const MEASURE_MATCH_DEFAULTS = {
  floor: 0.07,          // 잉크 밝기에서 빼는 바닥값 (미세 잡음·옅은 잔상 무시)
  diffTol: 0.10,        // 셀 차이에서 빼는 허용 오차 (압축 잡음·보간 오차 흡수)
  widthTolerance: 0.08, // 검출된 마디 폭 허용 오차 (±8%)
  l1Max: 0.09,          // 전체 잉크 차이 비율 상한
  maxBlockMax: 0.36,    // 가장 많이 다른 블록의 상대 차이 상한
  ratioMax: 40,         // maxBlock / mean 상한 (국소 차이 집중도)
  ratioFloor: 0.006,    // ratio 계산 시 mean 최솟값 (평균이 0에 가까울 때 과대 방지)
  strongMax: 4,         // 아주 뚜렷한 차이(|Δ|>0.55) 픽셀 수 상한
  strongDelta: 0.55,
  alignCoarseX: 4,      // 미세 격자 정렬 탐색 범위 (가로 ±4칸)
  alignCoarseY: 2,      // 세로 ±2칸
  alignPx: 3,           // 1px 해상도 미세 정렬 탐색 범위 (±3px)
  edgeMargin: 4,        // 마디 좌우 끝 잘림(마디선 위치 흔들림)을 피해 비교에서 빼는 픽셀 수
  // 마디 좌우 끝의 이 폭 안에 걸린 8×8 블록은 maxBlock·ratio 산정에서 뺀다(전체 l1에는 반영).
  // 닫는 마디선 조각이 가장자리 블록에 걸려 같은 마디인데 maxBlock 이 0.5~0.6 으로 튀던 문제
  // (실제 Off My Face 영상 e2·cut560: local-diff 오판)를 없앤다. 안쪽의 프렛 숫자·코드·오선은
  // 그대로 남아 2↔3, 0↔8, C↔Cadd9 같은 진짜 다른 마디는 계속 구분된다.
  blockEdgeMargin: 10
};

// 사용자가 고를 수 있는 판정 강도 (기본: 표준 · 반복 마디 보존)
const MEASURE_MATCH_PRESETS = {
  safe: { l1Max: 0.09, maxBlockMax: 0.36, ratioMax: 40, strongMax: 4 },
  strict: { l1Max: 0.055, maxBlockMax: 0.26, ratioMax: 28, strongMax: 1 },
  loose: { l1Max: 0.13, maxBlockMax: 0.40, ratioMax: 55, strongMax: 10 }
};

// 겹침(fuzzy) 판정에서 '노이즈 한 마디'에게 허용하는 완화 기준의 상한
const MEASURE_RELAXED_CAPS = { l1Max: 0.16, maxBlockMax: 0.50, ratioMax: 55, strongMax: 10 };

function detectClamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function detectMedian(values) {
  if (!values.length) return 0;

  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;

  return sorted.length % 2
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function detectLuminance(rgba, p) {
  return (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
}

// 색깔 있는 재생 하이라이트(노랑·연두·파랑·분홍 등)는 배경이 밝고 한 채널 이상이 밝다.
// R,G,B 중 가장 밝은 값(max)을 '잉크 밝기'로 쓰면
//   - 흰 종이/노란 하이라이트/파란 재생선 배경 → 모두 밝음(잉크 아님)
//   - 검은 잉크·회색 오선·프렛 숫자(하이라이트 위에 덮여도) → 어두움(잉크)
// 이 되어, 하이라이트가 있든 없든 같은 잉크 정보만 남는다.
function detectInkField(width, height, rgba, options) {
  const opts = Object.assign({}, DETECT_DEFAULTS, options || {});
  const total = width * height;
  const hist = new Uint32Array(256);
  const step = Math.max(1, Math.floor(total / 400000));
  let sampled = 0;
  let sumV = 0;

  for (let i = 0; i < total; i += step) {
    const p = i * 4;
    const v = Math.max(rgba[p], rgba[p + 1], rgba[p + 2]);
    hist[v]++;
    sumV += v;
    sampled++;
  }

  const inverted = sampled ? (sumV / sampled) < 110 : false;
  const histEff = new Uint32Array(256);

  for (let v = 0; v < 256; v++) {
    histEff[inverted ? 255 - v : v] += hist[v];
  }

  // 종이(배경) 밝기 추정
  // 1) 상위 5% 경계값(p95)을 먼저 찾고
  // 2) 그 근처의 밝은 픽셀들(v >= p95 * 0.75)의 중앙값을 종이 밝기로 쓴다.
  //    (흰 여백이 섞였거나 노이즈가 있는 회색 종이에서도 안정적)
  let acc = 0;
  let p95 = 255;

  for (let v = 255; v >= 0; v--) {
    acc += histEff[v];
    if (acc >= sampled * 0.05) { p95 = v; break; }
  }

  const brightCut = Math.max(60, Math.round(p95 * 0.75));
  let brightCount = 0;

  for (let v = brightCut; v < 256; v++) brightCount += histEff[v];

  let paper = p95;
  if (brightCount > 0) {
    const mid = brightCount >> 1;
    let bAcc = 0;
    for (let v = brightCut; v < 256; v++) {
      bAcc += histEff[v];
      if (bAcc > mid) { paper = v; break; }
    }
  }

  if (paper < 40) paper = 40;

  const sensitivity = Number.isFinite(opts.sensitivity)
    ? opts.sensitivity
    : DETECT_DEFAULTS.sensitivity;

  // 잉크 판정: 종이보다 inkMin 이상 어두운 픽셀.
  // 종이 밝기의 4.5%를 바닥으로 두어, 흰 여백(255)과 악보 종이(246)처럼
  // 아주 밝은 회색 차이를 잉크로 착각하지 않게 한다.
  const relInk = Math.round(paper * 0.045);
  const inkMin = detectClamp(
    Math.max(relInk, Math.round(6 + (50 - sensitivity) * 0.35)),
    4,
    80
  );

  const dark = new Uint8Array(total);
  const bin = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    let v = Math.max(rgba[p], rgba[p + 1], rgba[p + 2]);
    if (inverted) v = 255 - v;
    let d = paper - v;
    if (d < 0) d = 0; else if (d > 255) d = 255;
    dark[i] = d;
    bin[i] = d >= inkMin ? 1 : 0;
  }

  return { paper, inverted, inkMin, dark, bin };
}

/**
 * 행별로 가로로 길게 이어진 잉크(오선 후보)를 찾아,
 * 간격이 일정한 5줄(표준 오선) 또는 6줄(기타 TAB) 오선 묶음을 시스템으로 만든다.
 * 프레임 테두리처럼 홀로 떨어진 가로선은 오선으로 인정하지 않는다.
 */
function detectStaffSystems(field, width, height) {
  const bin = field.bin;
  const dark = field.dark;
  const cov = new Float32Array(height);
  const mean = new Float32Array(height);
  let maxCov = 0;

  for (let y = 0; y < height; y++) {
    const off = y * width;
    let c = 0;
    let s = 0;

    for (let x = 0; x < width; x++) {
      c += bin[off + x];
      s += dark[off + x];
    }

    cov[y] = c / width;
    mean[y] = s / width;
    if (cov[y] > maxCov) maxCov = cov[y];
  }

  const covCut = Math.max(0.22, Math.min(0.86, maxCov * 0.58));
  const maxThick = Math.max(3, Math.round(width * 0.012));
  const bands = [];
  let y = 0;

  while (y < height) {
    if (cov[y] < covCut) { y++; continue; }

    let y1 = y;
    let wsum = 0;
    let wc = 0;
    let peak = 0;

    while (y1 < height && cov[y1] >= covCut) {
      const w = Math.max(0.001, mean[y1]);
      wsum += y1 * w;
      wc += w;
      if (cov[y1] > peak) peak = cov[y1];
      y1++;
    }

    const thick = y1 - y;

    if (thick <= maxThick) {
      bands.push({
        top: y,
        bottom: y1 - 1,
        center: wsum / wc,
        thick,
        cov: peak
      });
    }

    y = y1;
  }

  const empty = { systems: [], staves: [], dropped: 0, lineSpacing: 0, borderRow: null };

  if (bands.length < 5) return empty;

  const gaps = [];
  for (let i = 1; i < bands.length; i++) {
    gaps.push(bands[i].center - bands[i - 1].center);
  }

  let s = detectMedian(gaps.filter(g => g >= 2));
  const near = gaps.filter(g => g >= s * 0.5 && g <= s * 1.7);
  if (near.length >= 3) s = detectMedian(near);
  if (!(s >= 2)) return empty;

  // 같은 간격으로 이어진 줄들을 한 묶음(체인)으로
  const chains = [];
  let cur = null;

  for (const band of bands) {
    if (!cur) {
      cur = { bands: [band] };
      chains.push(cur);
      continue;
    }

    const gap = band.center - cur.bands[cur.bands.length - 1].center;

    if (gap > s * 1.55 || gap < s * 0.55) {
      cur = { bands: [band] };
      chains.push(cur);
    } else {
      cur.bands.push(band);
    }
  }

  const staves = [];
  let dropped = 0;

  for (const chain of chains) {
    let lines = chain.bands.slice();

    // 줄이 6개를 넘으면 앞뒤의 이상한 줄을 떼어 낸다
    while (lines.length > 6) {
      const gs = [];
      for (let i = 1; i < lines.length; i++) gs.push(lines[i].center - lines[i - 1].center);
      const med = detectMedian(gs);
      const firstDev = Math.abs(gs[0] - med);
      const lastDev = Math.abs(gs[gs.length - 1] - med);
      if (lastDev >= firstDev) lines.pop(); else lines.shift();
    }

    if (lines.length < 4) {
      // 오선 조각(2~3줄)은 버리되 개수는 기록
      if (lines.length >= 2) dropped++;
      continue;
    }

    const gs = [];
    for (let i = 1; i < lines.length; i++) gs.push(lines[i].center - lines[i - 1].center);
    const med = detectMedian(gs);
    let uniform = med >= 2;
    for (const g of gs) {
      if (Math.abs(g - med) > med * 0.22) { uniform = false; break; }
    }

    if (!uniform || lines.length < 5 || lines.length > 6) {
      dropped++;
      continue;
    }

    // 최소제곱 직선으로 줄 간격·첫 줄 위치를 정밀하게 추정 (행 양자화 오차를 줄여
    // 프레임마다 같은 마디가 같은 크기로 잘리게 한다)
    const nLines = lines.length;
    const iBar = (nLines - 1) / 2;
    let yBar = 0;
    for (const ln of lines) yBar += ln.center;
    yBar /= nLines;

    let num = 0;
    let den = 0;
    for (let li = 0; li < nLines; li++) {
      const dx = li - iBar;
      num += dx * (lines[li].center - yBar);
      den += dx * dx;
    }

    const slope = den > 0 ? num / den : med;
    const topFit = yBar - slope * iBar;
    const bottomFit = topFit + slope * (nLines - 1);
    let regular = slope >= 2;

    for (let li = 0; li < nLines; li++) {
      if (Math.abs(lines[li].center - (topFit + li * slope)) > slope * 0.22) { regular = false; break; }
    }

    if (!regular) {
      dropped++;
      continue;
    }

    staves.push({
      lines,
      top: topFit,
      bottom: bottomFit,
      lineSpacing: slope,
      lineCount: nLines
    });
  }

  staves.sort((a, b) => a.top - b.top);

  // 5줄 표준 오선 두 개가 가까이 있으면(피아노 그랜드 스태프) 한 시스템으로 유지
  const systems = [];

  for (const staff of staves) {
    const prev = systems[systems.length - 1];

    if (
      prev &&
      staff.lineCount === 5 &&
      prev.groups[0].lineCount === 5 &&
      staff.top - prev.bottom <= prev.lineSpacing * 4.8
    ) {
      prev.groups.push(staff);
      prev.bottom = staff.bottom;
      prev.staffType = "grand";
      prev.lineSpacing = Math.min(prev.lineSpacing, staff.lineSpacing);
      continue;
    }

    systems.push({
      groups: [staff],
      top: staff.top,
      bottom: staff.bottom,
      lineSpacing: staff.lineSpacing,
      lineCount: staff.lineCount,
      staffType: staff.lineCount >= 6 ? "tab" : "standard"
    });
  }

  // 다른 시스템의 오선과 겹치지 않는 '프레임 테두리' 가로줄 표시
  const borderRow = new Uint8Array(height);
  const nearStaff = new Uint8Array(height);

  for (const sys of systems) {
    const sSys = sys.lineSpacing;
    for (let y2 = Math.max(0, Math.floor(sys.top - sSys * 0.7)); y2 <= Math.min(height - 1, Math.ceil(sys.bottom + sSys * 0.7)); y2++) {
      nearStaff[y2] = 1;
    }
  }

  for (let y2 = 0; y2 < height; y2++) {
    if (!nearStaff[y2] && cov[y2] >= 0.7) borderRow[y2] = 1;
  }

  return { systems, staves, dropped, lineSpacing: s, borderRow };
}

/**
 * 악보 픽셀에서 오선(줄)·마디선·개별 마디를 검출한다.
 * 5줄 표준 오선과 6줄 기타 TAB 오선을 모두 지원한다.
 *
 * @param {number} width  이미지 폭(px)
 * @param {number} height 이미지 높이(px)
 * @param {Uint8ClampedArray} rgba  width*height*4 RGBA 픽셀 데이터
 * @param {{sensitivity?: number, autoSplit?: boolean, aboveLines?: number, belowLines?: number}} [options]
 * @returns {{
 *   ok: boolean, reason: string, paper: number,
 *   lines: Array<{x:number,y:number,w:number,h:number,barCount:number,totalBars:number,sliced:boolean,partial:boolean,confidence:string,systemIndex:number,chunkIndex:number,staffType:string,lineCount:number}>,
 *   systems: Array<{index:number,top:number,bottom:number,groups:number,lines:number,staffType:string,barCount:number,confidence:string,sliced:boolean,chunks:number}>,
 *   measures: Array<{systemIndex:number,systemCount:number,measureIndex:number,x:number,y:number,w:number,h:number,complete:boolean,leftClosed:boolean,rightClosed:boolean,staffTop:number,staffBottom:number,lineSpacing:number,lineCount:number,staffType:string}>,
 *   summary: {systems:number,lines:number,dropped:number,high:number,medium:number,low:number,sliced:number,tabSystems:number,standardSystems:number,measures:number,completeMeasures:number}
 * }}
 */
function analyzeScorePixels(width, height, rgba, options) {
  const opts = Object.assign({}, DETECT_DEFAULTS, options || {});

  const result = {
    ok: false,
    reason: "",
    paper: 255,
    lines: [],
    systems: [],
    measures: [],
    summary: {
      systems: 0,
      lines: 0,
      dropped: 0,
      high: 0,
      medium: 0,
      low: 0,
      sliced: 0,
      tabSystems: 0,
      standardSystems: 0,
      measures: 0,
      completeMeasures: 0
    }
  };

  if (!width || !height || !rgba || width < 80 || height < 40) {
    result.reason = "이미지가 너무 작아 줄을 검출할 수 없습니다.";
    return result;
  }

  // ---- 1) 잉크 필드(하이라이트 무시) + 오선(줄) 검출 ----
  const field = detectInkField(width, height, rgba, opts);
  result.paper = field.paper;
  result.inverted = field.inverted;

  const staffInfo = detectStaffSystems(field, width, height);
  result.summary.dropped += staffInfo.dropped;

  const systems = staffInfo.systems;

  if (systems.length === 0) {
    result.reason = "오선(가로줄)을 찾지 못했습니다.";
    return result;
  }

  const bin = field.bin;
  const dark = field.dark;
  const borderRow = staffInfo.borderRow;

  // ---- 2) 시스템별 마디선 검출 · 마디 분할 ----
  const lines = [];
  const measures = [];
  let tabSystems = 0;
  let standardSystems = 0;

  for (let si = 0; si < systems.length; si++) {
    const sys = systems[si];
    const s = sys.lineSpacing;
    const sysTop = sys.top;
    const sysBottom = sys.bottom;

    if (sys.staffType === "tab") tabSystems++;
    else standardSystems++;

    const partial = sys.groups.some(g => g.lines.length < 4);

    // ---- 내용(오선 가로줄)의 좌우 범위 ----
    // 오선 가로줄이 지나가는 행들에서 잉크가 충분히 찍힌 열만 내용으로 본다.
    // (노이즈가 많은 캡처에서도 배경 잉크를 내용으로 착각하지 않는다)
    const lineRows = [];
    for (const g of sys.groups) {
      for (const ln of g.lines) {
        for (let yy = ln.top; yy <= ln.bottom; yy++) lineRows.push(yy);
      }
    }
    const lineNeed = Math.max(2, Math.ceil(lineRows.length * 0.55));

    // 세로로 프레임 끝까지 뻗은 테두리 기둥(오른쪽/왼쪽 검은 테두리) 제외
    const ignoreCol = new Uint8Array(width);

    for (let x = 0; x < width; x++) {
      let full = 0;
      for (let yy = 0; yy < height; yy++) full += bin[yy * width + x];
      const fullCov = full / height;

      if (fullCov < 0.45) continue;

      // 이 기둥의 잉크가 오선 위아래로 1.15줄 이상씩 뻗어 있으면 테두리 기둥
      let top = -1;
      let bottom = -1;
      for (let yy = 0; yy < height; yy++) {
        if (bin[yy * width + x]) { if (top < 0) top = yy; bottom = yy; }
      }

      // 오선 위아래로 1.15줄 이상씩 뻗은 기둥이라도, 프레임 좌우 가장자리 근처의
      // 테두리 기둥일 때만 프레임 테두리로 간주한다.
      // (여러 시스템의 마디선이 세로로 나란히 놓인 경우까지 테두리로 오인하지 않도록)
      const outsideStaff = top >= 0 && (top < sysTop - s * 1.15) && (bottom > sysBottom + s * 1.15);
      const edgeZone = x < width * 0.08 || x > width * 0.92;
      const edgeColumn = x < width * 0.02 || x > width * 0.98;

      if ((outsideStaff && edgeZone) || (edgeColumn && fullCov >= 0.6)) ignoreCol[x] = 1;
    }

    const colLineInk = new Int32Array(width);

    for (let x = 0; x < width; x++) {
      if (ignoreCol[x]) continue;
      let c = 0;
      for (const yy of lineRows) c += bin[yy * width + x];
      colLineInk[x] = c;
    }

    let contentLeft = -1;
    let contentRight = -1;

    for (let x = 0; x < width - 1; x++) {
      if (colLineInk[x] >= lineNeed || colLineInk[x + 1] >= lineNeed) { contentLeft = x; break; }
    }

    for (let x = width - 1; x >= 1; x--) {
      if (colLineInk[x] >= lineNeed || colLineInk[x - 1] >= lineNeed) { contentRight = x; break; }
    }

    if (
      contentLeft < 0 ||
      contentRight <= contentLeft ||
      contentRight - contentLeft < width * 0.15
    ) {
      result.summary.dropped++;
      continue;
    }

    const contentW = contentRight - contentLeft;

    // ---- 마디선 후보: 오선 위~아래를 세로로 꽉 채운 기둥 ----
    const rowRanges = sys.groups.map(g => [
      Math.max(0, Math.round(g.top)),
      Math.min(height - 1, Math.round(g.bottom))
    ]);

    let spanRows = 0;
    for (const range of rowRanges) spanRows += range[1] - range[0] + 1;

    const coverage = new Float32Array(width);
    const strength = new Float32Array(width);
    // 같은 열에서 세로로 '끊김 없이' 이어진 잉크의 최장 길이.
    // 진짜 마디선은 오선 위~아래를 한 줄로 끊김 없이 지나가지만, 여러 줄에 걸쳐 세로로 쌓인
    // 프렛 숫자 열(예: 여러 줄을 한번에 뜯는 코드의 0·3·0·0·2·3 세로 열)은 칸칸이 끊겨 있어
    // 전체 면적(coverage)만 보면 마디선처럼 보일 수 있다 → 끊김 없는 길이로 구분한다.
    const verticalRun = new Float32Array(width);

    for (let x = 0; x < width; x++) {
      if (ignoreCol[x]) continue;
      let c = 0;
      let st = 0;
      let run = 0;
      let bestRun = 0;
      for (const range of rowRanges) {
        for (let yy = range[0]; yy <= range[1]; yy++) {
          const on = bin[yy * width + x];
          c += on;
          st += dark[yy * width + x];
          if (on) {
            run++;
            if (run > bestRun) bestRun = run;
          } else {
            run = 0;
          }
        }
      }
      coverage[x] = c / spanRows;
      strength[x] = st / spanRows;
      verticalRun[x] = bestRun;
    }

    const sensitivity = Number.isFinite(opts.sensitivity)
      ? opts.sensitivity
      : DETECT_DEFAULTS.sensitivity;
    const covTh = detectClamp(0.92 - (sensitivity - 50) * 0.002, 0.82, 0.97);
    const barMinStrength = detectClamp(
      field.paper * 0.42 - (sensitivity - 50) * 0.25,
      45,
      115
    );
    const overshootLimit = Math.max(3, Math.round(s * 1.05));
    const maxBarThick = Math.max(4, Math.round(s * 1.3));
    const clusterGap = Math.max(2, Math.round(s * 0.55));
    // 진짜 마디선은 오선 위~아래를 거의 끊김 없이(≈100%) 지난다. 0.7 이면 민감도를 높혔을 때
    // 세로로 쌓인 코드 프렛 숫자열(예: C 코드의 1·1·0·3)이나 박자표 2/4 가 잉크가 두꺼워지며
    // 한 줄로 이어져 가짜 마디선이 된다(실제 Off My Face 영상 민감도 70: F133 이 54+113px 로 갈라짐).
    // 0.9 로 올려 진짜 마디선만 남긴다.
    const runTh = spanRows * 0.9;

    // 1) 잉크가 진하고 세로로 꼭 찬 '핵심 기중' 열 (끊김 없이 이어진 길이도 확인)
    const coreRuns = [];
    let cx = 0;

    while (cx < width) {
      if (!(coverage[cx] >= covTh && strength[cx] >= barMinStrength && verticalRun[cx] >= runTh)) { cx++; continue; }

      let x1 = cx;
      while (x1 < width && coverage[x1] >= covTh && strength[x1] >= barMinStrength && verticalRun[x1] >= runTh) x1++;

      if (x1 - cx <= maxBarThick) coreRuns.push({ left: cx, right: x1 - 1 });
      cx = x1;
    }

    // 2) 안티앨리어싱 여백까지 살짝 확장하고, 가까운 줄(겹세로줄)은 하나로 묶는다
    const expanded = [];

    for (const run of coreRuns) {
      let left = run.left;
      let right = run.right;
      let guard = 0;

      while (left - 1 >= 0 && !ignoreCol[left - 1] && coverage[left - 1] >= covTh && guard < 4) { left--; guard++; }
      guard = 0;
      while (right + 1 < width && !ignoreCol[right + 1] && coverage[right + 1] >= covTh && guard < 4) { right++; guard++; }
      if (right - left + 1 > maxBarThick + 4) continue;
      expanded.push({ left, right, coreRight: run.right });
    }

    const merged = [];

    for (const run of expanded) {
      const last = merged[merged.length - 1];

      if (last && run.left - last.right - 1 <= clusterGap) {
        last.right = Math.max(last.right, run.right);
        last.coreRight = Math.max(last.coreRight, run.coreRight);
      } else {
        merged.push({ left: run.left, right: run.right, coreRight: run.coreRight });
      }
    }

    // 3) 위/아래로 튀어나온 선(재생 커서·음표 기둥 등)과 두꺼운 덩어리 제외
    const clusters = [];

    for (const bar of merged) {
      const thick = bar.right - bar.left + 1;
      if (thick > maxBarThick + 4) continue;

      // 묶음 안에서 가장 진한 열을 기준으로 세로 오버슈트 측정
      let col = bar.left;
      let best = -1;
      for (let x = bar.left; x <= bar.right; x++) {
        if (strength[x] > best) { best = strength[x]; col = x; }
      }

      const spT = Math.max(0, Math.round(sysTop));
      const spB = Math.min(height - 1, Math.round(sysBottom));

      let up = 0;
      for (let yy = spT - 1; yy >= 0 && bin[yy * width + col]; yy--) up++;

      let down = 0;
      for (let yy = spB + 1; yy < height && bin[yy * width + col]; yy++) down++;

      if (up >= overshootLimit || down >= overshootLimit) continue;

      let maxCov = 0;
      for (let x = bar.left; x <= bar.right; x++) {
        if (coverage[x] > maxCov) maxCov = coverage[x];
      }

      clusters.push({
        left: bar.left,
        right: bar.right,
        coreRight: bar.coreRight,
        center: (bar.left + bar.right) / 2,
        score: maxCov,
        strength: best,
        col
      });
    }

    // 4-1) 재생 커서(재생 중인 위치를 가리키는 세로선) 탐지
    // 오선 위~아래를 채우지만 마디선보다 흐리고, 오선 밖으로 길게 뻗은 선 → 인쇄할 때 지운다.
    const cursorCols = [];
    const cursorMinStrength = Math.max(14, Math.round(field.paper * 0.06));
    const spT0 = Math.max(0, Math.round(sysTop));
    const spB0 = Math.min(height - 1, Math.round(sysBottom));

    for (let x = 0; x < width; x++) {
      if (ignoreCol[x]) continue;
      if (!(coverage[x] >= covTh && strength[x] < barMinStrength && strength[x] >= cursorMinStrength)) continue;

      let up = 0;
      for (let yy = spT0 - 1; yy >= 0 && bin[yy * width + x]; yy--) up++;

      let down = 0;
      for (let yy = spB0 + 1; yy < height && bin[yy * width + x]; yy++) down++;

      if (up >= overshootLimit || down >= overshootLimit) cursorCols.push(x);
    }

    // 가까운 커서 열(aa 여백 포함) 합치기
    const erases = [];

    for (const x of cursorCols) {
      const last = erases[erases.length - 1];
      if (last && x - last[1] <= 4) last[1] = Math.max(last[1], x + 1);
      else erases.push([x - 1, x + 1]);
    }

    // 4) 왼쪽 머리말 영역(시스템 시작선·음자리표·박자표 자리)의 선은 마디 경계로 치지 않는다
    const startZone = contentLeft + Math.max(3, contentW * 0.03);
    let startCluster = null;
    const cuts = [];

    for (const cluster of clusters) {
      if (!startCluster && cluster.center <= startZone) {
        startCluster = cluster;
      } else {
        cuts.push(cluster);
      }
    }

    const marginLeft = contentLeft;
    const leftClosed0 = !!startCluster || marginLeft >= Math.max(4, width * 0.012);

    // 5) 경계 목록 → 개별 마디 구간
    // 자를 위치는 안티앨리어싱 여백이 아니라 마디선의 진한 핵심 기둥 오른쪽 끝+1 로 고정한다.
    // (프레임마다 여백 폭이 달라져도 같은 마디의 잘린 폭이 일정해져 비교가 안정된다)
    const firstX = startCluster ? startCluster.coreRight + 1 : contentLeft;
    const boundaries = [{ x: firstX, closed: leftClosed0 }];

    // 오른쪽 프레임 가장자리에서 오선 잉크가 잘려 나간 프레임(스크롤 도중·정착 직전 프레임)에서는
    // 가장자리에 붙은 마지막 세로줄이 프레임 밖으로 이어지는 마디선 조각일 수 있다.
    // 그런 세로줄을 닫는 마디선으로 치면 잘린 마디(끝 마디선이 프레임 밖으로 잘린 사본)가
    // '완성 마디'로 오인돼 전체 마디의 기준 사본이 된다.
    const rightEdgeCut = contentRight >= width - 2;

    for (let ci = 0; ci < cuts.length; ci++) {
      const cut = cuts[ci];
      const edgeCut = rightEdgeCut && ci === cuts.length - 1 && cut.coreRight + 1 >= width - 4;
      boundaries.push({ x: cut.coreRight + 1, closed: !edgeCut });
    }
    boundaries.push({ x: contentRight + 1, closed: false });

    const segments = [];
    const minSegW = Math.max(6, contentW * 0.03);

    for (let i = 0; i < boundaries.length - 1; i++) {
      const a = boundaries[i];
      const b = boundaries[i + 1];
      const w = b.x - a.x;
      if (w < minSegW) continue;

      segments.push({
        x0: a.x,
        x1: b.x,
        width: w,
        leftClosed: a.closed,
        rightClosed: b.closed
      });
    }

    if (segments.length === 0) {
      result.summary.dropped++;
      continue;
    }

    // 오른쪽 종지선(닫는 마디선)은 interior에서 제외
    let closingCluster = null;
    if (cuts.length) {
      const lastCut = cuts[cuts.length - 1];
      if (lastCut.coreRight + 1 >= contentRight + 1 - Math.max(2, Math.round(contentW * 0.012))) {
        closingCluster = lastCut;
      }
    }

    const interior = cuts.filter(c => c !== closingCluster);
    const barCount = segments.length;

    let minStrength = 1;
    for (const bar of cuts) {
      if (bar.score < minStrength) minStrength = bar.score;
    }

    let minWidth = contentW;
    for (const seg of segments) {
      if (seg.width < minWidth) minWidth = seg.width;
    }

    const widthsOk = minWidth >= contentW * 0.05;

    let confidence = "low";
    if (
      !partial &&
      interior.length > 0 &&
      barCount >= 2 &&
      barCount <= 12 &&
      widthsOk
    ) {
      confidence = minStrength >= 0.93 ? "high" : "medium";
    }

    const canSlice =
      opts.autoSplit &&
      !partial &&
      barCount > 4 &&
      barCount <= 12 &&
      confidence !== "low";

    // ---- 세로 악보용 줄(4마디씩 분할) ----
    const chunkBounds = [segments[0].x0];
    if (canSlice) {
      for (let ci = 4; ci < segments.length; ci += 4) chunkBounds.push(segments[ci].x0);
    }
    chunkBounds.push(contentRight + 1);

    const limitTop = si > 0 ? (systems[si - 1].bottom + sysTop) / 2 : 0;
    const limitBottom = si < systems.length - 1 ? (sysBottom + systems[si + 1].top) / 2 : height - 1;

    const cropTop = Math.max(0, Math.floor(Math.max(limitTop, sysTop - s * 3)));
    const cropBottom = Math.min(
      height - 1,
      Math.ceil(Math.min(limitBottom, sysBottom + s * 3))
    );
    const cropH = cropBottom - cropTop + 1;
    const chunkTotal = chunkBounds.length - 1;

    result.systems.push({
      index: si + 1,
      top: sysTop,
      bottom: sysBottom,
      groups: sys.groups.length,
      lines: sys.lineCount,
      staffType: sys.staffType,
      barCount,
      confidence,
      sliced: canSlice,
      chunks: chunkTotal,
      completeMeasures: segments.filter(seg => seg.leftClosed && seg.rightClosed).length,
      partialMeasures: segments.filter(seg => !(seg.leftClosed && seg.rightClosed)).length
    });

    const padX = Math.round(width * 0.008);

    for (let ci = 0; ci < chunkTotal; ci++) {
      const x0 = chunkBounds[ci] - (ci === 0 ? padX : 0);
      const x1 = chunkBounds[ci + 1] + (ci === chunkTotal - 1 ? padX : 0);

      const cx2 = Math.max(0, Math.floor(x0));
      const cw = Math.min(width - cx2, Math.ceil(x1) - cx2);

      if (cw < 10) continue;

      const barsInChunk = canSlice
        ? Math.min(4, barCount - ci * 4)
        : barCount;

      lines.push({
        x: cx2,
        y: cropTop,
        w: cw,
        h: cropH,
        systemIndex: si + 1,
        chunkIndex: ci + 1,
        barCount: barsInChunk,
        totalBars: barCount,
        sliced: canSlice,
        partial,
        confidence,
        staffType: sys.staffType,
        lineCount: sys.lineCount
      });

      result.summary[confidence]++;
      if (canSlice) result.summary.sliced++;
    }

    // ---- 가로 마디 연결용 개별 마디 (위: 코드 기호·템포 자리, 아래: 가사 자리 포함) ----
    const above = (Number.isFinite(opts.aboveLines) ? opts.aboveLines : DETECT_DEFAULTS.aboveLines) * s;
    const below = (Number.isFinite(opts.belowLines) ? opts.belowLines : DETECT_DEFAULTS.belowLines) * s;

    let mTop = Math.floor(Math.max(limitTop, sysTop - above));
    let mBottom = Math.ceil(Math.min(limitBottom, sysBottom + below));

    mTop = Math.max(0, Math.min(height - 1, mTop));
    mBottom = Math.max(mTop, Math.min(height - 1, mBottom));

    // 프레임 테두리 가로줄은 잘라낸다
    while (mTop < sysTop && borderRow[mTop]) mTop++;
    while (mBottom > sysBottom && borderRow[mBottom]) mBottom--;

    for (let mi = 0; mi < segments.length; mi++) {
      const seg = segments[mi];

      measures.push({
        systemIndex: si + 1,
        systemCount: systems.length,
        measureIndex: mi + 1,
        x: seg.x0,
        y: mTop,
        w: seg.width,
        h: mBottom - mTop + 1,
        complete: seg.leftClosed && seg.rightClosed,
        leftClosed: seg.leftClosed,
        rightClosed: seg.rightClosed,
        staffTop: sysTop,
        staffBottom: sysBottom,
        lineSpacing: s,
        lineCount: sys.lineCount,
        staffType: sys.staffType,
        playerCursorCols: erases
      });
    }
  }

  result.lines = lines;
  result.measures = measures;
  result.summary.systems = result.systems.length;
  result.summary.lines = lines.length;
  result.summary.tabSystems = tabSystems;
  result.summary.standardSystems = standardSystems;
  result.summary.measures = measures.length;
  result.summary.completeMeasures = measures.filter(m => m.complete).length;
  result.ok = lines.length > 0;

  // 가로 마디만 있고 세로 줄(lines)이 없을 리는 없지만, 방어적으로 처리
  if (!result.ok && measures.length > 0) result.ok = true;

  if (!result.ok) {
    result.reason = "오선은 찾았지만 사용할 수 있는 줄을 만들지 못했습니다.";
  }

  return result;
}

// ---------------------------------------------------------------------
// 가로 마디 연결 파이프라인 (순수 픽셀 함수)
// ---------------------------------------------------------------------

function buildFrameInkArrays(width, height, rgba) {
  const total = width * height;
  const v = new Uint8Array(total);
  const tint = new Uint8Array(total);

  for (let i = 0, p = 0; i < total; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const mx = Math.max(r, g, b);
    v[i] = mx;
    const mn = Math.min(r, g, b);
    if (mx - mn >= 12 && mx >= 150) tint[i] = 1;
  }

  return { v, tint };
}

/**
 * 프레임에서 검출한 마디 1개를 표준 크기(오선 간격 MEASURE_LINE_PX, 오선 위치 고정)의
 * RGBA 캔버스 데이터로 잘라 넣는다.
 * - geom: { x, y, w, h, staffTop, lineSpacing, playerCursorCols } (rgba 와 같은 좌표계)
 * - opts.clean=true 이면 색깔 하이라이트 배경을 흰 종이로 바꾼 흑백으로 출력
 * - opts.inkArrays 를 넘기면 프레임에서 미리 계산한 밝기/틴트 배열을 재사용한다(빠름)
 * - tintFraction: 원본에서 색깔 배경(재생 하이라이트)이 차지하는 비율 → '깨끗한 사본' 고르기용
 */
function buildCanonicalMeasure(srcWidth, srcHeight, rgba, geom, options) {
  const opts = Object.assign({ clean: true, paper: 255 }, options || {});
  const s = Math.max(1, geom.lineSpacing);
  const inv = s / MEASURE_LINE_PX;                  // 출력 1px 당 원본 px
  const outW = Math.max(8, Math.min(MEASURE_MAX_WIDTH, Math.round(geom.w / inv)));
  const outH = MEASURE_CANON_H;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const left = geom.x;
  const right = geom.x + geom.w;
  const top = geom.y;
  const bottom = geom.y + geom.h;
  const paper = Math.max(120, opts.paper || 255);
  const whitePoint = Math.max(100, paper - 8);
  const invRange = 255 / (whitePoint - 15);

  const arrays = opts.inkArrays || buildFrameInkArrays(srcWidth, srcHeight, rgba);
  const V = arrays.v;
  const T = arrays.tint;

  // 열(가로 위치) 사전 계산
  const xi0 = new Int32Array(outW);
  const xi1 = new Int32Array(outW);
  const fxA = new Float32Array(outW);
  const colSkip = new Uint8Array(outW);
  const erase = Array.isArray(geom.playerCursorCols) ? geom.playerCursorCols : [];

  for (let ox = 0; ox < outW; ox++) {
    const sx = left + (ox + 0.5) * inv;

    if (sx < left || sx >= right) { colSkip[ox] = 2; continue; }

    for (let e = 0; e < erase.length; e++) {
      if (sx >= erase[e][0] - 0.5 && sx <= erase[e][1] + 0.5) { colSkip[ox] = 1; break; }
    }

    if (colSkip[ox] === 1) {
      // 지울 열이라도 좌표 계산은 필요(아주 진한 글자는 살릴 수 있게)
    } else {
      colSkip[ox] = 0;
    }

    const x0 = Math.floor(sx);
    fxA[ox] = sx - x0;
    xi0[ox] = x0 < 0 ? 0 : (x0 >= srcWidth ? srcWidth - 1 : x0);
    xi1[ox] = x0 + 1 < 0 ? 0 : (x0 + 1 >= srcWidth ? srcWidth - 1 : x0 + 1);
  }

  let tinted = 0;
  let inside = 0;

  // 지울(재생 커서) 열은 양옆 정상 열의 값을 이어 그려 오선·가로줄이 끊기지 않게 한다
  const altL = new Int32Array(outW).fill(-1);
  const altR = new Int32Array(outW).fill(-1);
  for (let ox2 = 0; ox2 < outW; ox2++) {
    if (colSkip[ox2] !== 1) continue;
    for (let k = ox2 - 1; k >= 0; k--) { if (colSkip[k] === 0) { altL[ox2] = k; break; } }
    for (let k = ox2 + 1; k < outW; k++) { if (colSkip[k] === 0) { altR[ox2] = k; break; } }
  }

  for (let oy = 0; oy < outH; oy++) {
    const sy = geom.staffTop + (oy + 0.5 - MEASURE_TOP_PAD) * inv;
    const rowOff = oy * outW * 4;

    if (sy < top || sy >= bottom) {
      out.fill(255, rowOff, rowOff + outW * 4);
      continue;
    }

    const y0 = Math.floor(sy);
    const fy = sy - y0;
    const yi0 = y0 < 0 ? 0 : (y0 >= srcHeight ? srcHeight - 1 : y0);
    const yi1 = y0 + 1 < 0 ? 0 : (y0 + 1 >= srcHeight ? srcHeight - 1 : y0 + 1);
    const r0 = yi0 * srcWidth;
    const r1 = yi1 * srcWidth;

    for (let ox = 0; ox < outW; ox++) {
      const o = rowOff + ox * 4;

      if (colSkip[ox] === 2) {
        out[o] = 255; out[o + 1] = 255; out[o + 2] = 255; out[o + 3] = 255;
        continue;
      }

      if (colSkip[ox] === 1) {
        // 지운 열: 아주 진한 잉크(코드 기호·음표·숫자 글자)는 그대로 살리고,
        // 나머지는 양옆 정상 열 보간값으로 채워 재생 커서 선을 지운다 (오선도 이어 짐)
        const c0 = xi0[ox];
        const c1 = xi1[ox];
        const tx = fxA[ox];
        const t0 = V[r0 + c0] + (V[r0 + c1] - V[r0 + c0]) * tx;
        const t1 = V[r1 + c0] + (V[r1 + c1] - V[r1 + c0]) * tx;
        let vv = t0 + (t1 - t0) * fy;

        if (!(vv < whitePoint * 0.66)) {
          let sum = 0;
          let cnt = 0;
          const li = altL[ox];
          const ri = altR[ox];

          if (li >= 0) {
            const a0 = xi0[li], a1 = xi1[li], at = fxA[li];
            const u0 = V[r0 + a0] + (V[r0 + a1] - V[r0 + a0]) * at;
            const u1 = V[r1 + a0] + (V[r1 + a1] - V[r1 + a0]) * at;
            sum += u0 + (u1 - u0) * fy;
            cnt++;
          }

          if (ri >= 0) {
            const b0 = xi0[ri], b1 = xi1[ri], bt = fxA[ri];
            const w0 = V[r0 + b0] + (V[r0 + b1] - V[r0 + b0]) * bt;
            const w1 = V[r1 + b0] + (V[r1 + b1] - V[r1 + b0]) * bt;
            sum += w0 + (w1 - w0) * fy;
            cnt++;
          }

          vv = cnt ? sum / cnt : 255;
        }

        let gv = ((vv - 15) * invRange + 0.5) | 0;
        if (gv < 0) gv = 0; else if (gv > 255) gv = 255;
        if (opts.clean && gv >= 243) gv = 255;
        out[o] = gv; out[o + 1] = gv; out[o + 2] = gv; out[o + 3] = 255;
        continue;
      }

      const c0 = xi0[ox];
      const c1 = xi1[ox];
      const tx = fxA[ox];
      const a00 = V[r0 + c0], a01 = V[r0 + c1], a10 = V[r1 + c0], a11 = V[r1 + c1];
      const topv = a00 + (a01 - a00) * tx;
      const botv = a10 + (a11 - a10) * tx;
      const vv = topv + (botv - topv) * fy;

      inside++;
      if (T[r0 + c0] | T[r0 + c1] | T[r1 + c0] | T[r1 + c1]) tinted++;

      if (opts.clean) {
        let gv = ((vv - 15) * invRange + 0.5) | 0;
        if (gv < 0) gv = 0; else if (gv > 255) gv = 255;
        if (gv >= 243) gv = 255;
        out[o] = gv; out[o + 1] = gv; out[o + 2] = gv; out[o + 3] = 255;
      } else {
        const p00 = (r0 + c0) * 4, p01 = (r0 + c1) * 4, p10 = (r1 + c0) * 4, p11 = (r1 + c1) * 4;
        for (let c = 0; c < 3; c++) {
          const cv0 = rgba[p00 + c] + (rgba[p01 + c] - rgba[p00 + c]) * tx;
          const cv1 = rgba[p10 + c] + (rgba[p11 + c] - rgba[p10 + c]) * tx;
          out[o + c] = cv0 + (cv1 - cv0) * fy;
        }
        out[o + 3] = 255;
      }
    }
  }

  // 재생 커서를 지운 열을 표준 캔버스 좌표로 기록 (나중에 같은 마디 비교 시 그 열은 무시한다)
  const cursorCols = [];
  for (let e = 0; e < erase.length; e++) {
    const a = Math.floor((erase[e][0] - left) / inv);
    const b = Math.ceil((erase[e][1] - left) / inv);
    if (b < 0 || a >= outW) continue;
    cursorCols.push([Math.max(0, a), Math.min(outW - 1, b)]);
  }

  return {
    width: outW,
    height: outH,
    rgba: out,
    tintFraction: inside ? tinted / inside : 0,
    cursorCols,
    cursorCount: cursorCols.length,
    // 원본 검출 좌표(표준 캔버스로 옮기기 전) — 프레임마다 바뀌는 마디선 검출 폭·오선 간격을
    // 표준 좌표로 되돌려 같은 마디를 같은 크기로 맞춘 비교에 쓴다.
    sourceWidth: geom.w,
    sourceSpacing: geom.lineSpacing
  };
}

function computeMeasureSignature(canon) {
  const w = canon.width;
  const h = canon.height;
  const rgba = canon.rgba;
  const gw = MEASURE_SIG_W;
  const gh = MEASURE_SIG_H;
  const grid = new Float32Array(gw * gh);

  for (let j = 0; j < gh; j++) {
    const y0 = Math.floor(j * h / gh);
    const y1 = Math.max(y0 + 1, Math.floor((j + 1) * h / gh));

    for (let i = 0; i < gw; i++) {
      const x0 = Math.floor(i * w / gw);
      const x1 = Math.max(x0 + 1, Math.floor((i + 1) * w / gw));
      let sum = 0;
      let count = 0;

      for (let y = y0; y < y1 && y < h; y++) {
        for (let x = x0; x < x1 && x < w; x++) {
          const p = (y * w + x) * 4;
          const v = Math.max(rgba[p], rgba[p + 1], rgba[p + 2]);
          sum += 255 - v;
          count++;
        }
      }

      grid[j * gw + i] = count ? (sum / count) / 255 : 0;
    }
  }

  const data = new Float32Array(gw * gh);
  const rowVals = new Float32Array(gw);
  let energy = 0;

  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) rowVals[i] = grid[j * gw + i];
    const base = detectMedian(Array.from(rowVals));

    for (let i = 0; i < gw; i++) {
      const v = grid[j * gw + i] - base;
      data[j * gw + i] = v;
      energy += v * v;
    }
  }

  // 정규화 (평균 제곱 제곱근=1)
  const norm = Math.sqrt(energy) || 1;
  for (let i = 0; i < data.length; i++) data[i] /= norm;

  // 고해상도 잉크 격자 (224×72): 숫자 하나 차이처럼 작은 국소 차이를 잡기 위한 비교용.
  // 행 중앙값을 빼지 않은 '있는 그대로의 잉크 밝기'다.
  const fine = new Uint8Array(MEASURE_FINE_W * MEASURE_FINE_H);
  for (let j = 0; j < MEASURE_FINE_H; j++) {
    const y0 = Math.floor(j * h / MEASURE_FINE_H);
    const y1 = Math.max(y0 + 1, Math.floor((j + 1) * h / MEASURE_FINE_H));
    for (let i = 0; i < MEASURE_FINE_W; i++) {
      const x0 = Math.floor(i * w / MEASURE_FINE_W);
      const x1 = Math.max(x0 + 1, Math.floor((i + 1) * w / MEASURE_FINE_W));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1 && y < h; y++) {
        for (let x = x0; x < x1 && x < w; x++) {
          const p = (y * w + x) * 4;
          sum += 255 - Math.max(rgba[p], rgba[p + 1], rgba[p + 2]);
          count++;
        }
      }
      fine[j * MEASURE_FINE_W + i] = count ? Math.round((sum / count) / 255 * 255) : 0;
    }
  }

  return { gw, gh, data, energy, fine };
}

/**
 * 두 마디 특징의 최적 일치 위치(작은 가로·세로 밀림 허용)와 정규화 상관도.
 * 1에 가까울수록 같은 마디. 일치하는 위치가 없으면 null.
 */
function measureBestShift(sigA, sigB) {
  if (!sigA || !sigB || !sigA.data || !sigB.data) return null;

  const gw = sigA.gw;
  const gh = sigA.gh;
  const da = sigA.data;
  const db = sigB.data;
  let best = { ncc: -1, dx: 0, dy: 0 };

  for (let dy = -2; dy <= 2; dy++) {
    const yStart = Math.max(0, -dy);
    const yEnd = Math.min(gh, gh - dy);

    for (let dx = -3; dx <= 3; dx++) {
      const xStart = Math.max(0, -dx);
      const xEnd = Math.min(gw, gw - dx);
      let dot = 0;
      let na = 0;
      let nb = 0;

      for (let y = yStart; y < yEnd; y++) {
        const ra = y * gw;
        const rb = (y + dy) * gw;

        for (let x = xStart; x < xEnd; x++) {
          const a = da[ra + x];
          const b = db[rb + x + dx];
          dot += a * b;
          na += a * a;
          nb += b * b;
        }
      }

      const denom = Math.sqrt(na * nb);
      if (denom < 1e-9) continue;
      const ncc = dot / denom;
      if (ncc > best.ncc) best = { ncc, dx, dy };
    }
  }

  return best.ncc > -1 ? best : null;
}

/**
 * 두 마디 특징의 정규화 상관도(작은 가로·세로 밀림 허용). 1에 가까울수록 같은 마디.
 */
function measureSimilarity(sigA, sigB) {
  const best = measureBestShift(sigA, sigB);
  return best ? best.ncc : -1;
}

// ---------------------------------------------------------------------
// 정밀 마디 비교 — 실제 영상 캡처의 흔들림·압축 잡음·잔상에 견디는 픽셀 비교
// ---------------------------------------------------------------------

// 마디 표준 캔버스(rgba)에서 잉크 밝기 배열을 만든다 (0=종이, 1에 가까울수록 진한 잉크).
// 바닥값(floor)을 빼서 압축 잡음·옅은 잔상은 0으로 만든다. canon 에 캐시.
function measureInkOf(canon, floor) {
  const w = canon.width || 0;
  const h = canon.height || MEASURE_CANON_H;
  if (canon.__ink && canon.__ink.w === w && canon.__ink.h === h && canon.__ink.floor === floor) {
    return canon.__ink.arr;
  }
  const rgba = canon.rgba;
  const arr = new Float32Array(w * h);
  for (let i = 0, p = 0; i < arr.length; i++, p += 4) {
    const mx = Math.max(rgba[p], rgba[p + 1], rgba[p + 2]);
    const v = (255 - mx) / 255 - floor;
    arr[i] = v > 0 ? v : 0;
  }
  canon.__ink = { w, h, floor, arr };
  return arr;
}

// canonB 의 마디를 canonA 의 표준 캔버스 좌표(폭 wTarget, 높이 MEASURE_CANON_H)로 옮긴 잉크 배열.
//  - kx: 가로 배율 (표준 캔버스 가운데를 기준으로 B 를 kx 배로 늘리거나 줄임)
//  - ry: 세로 배율 (오선 위 기준점 TOP_PAD 고정)
// 두 프레임의 마디선 검출 오차·zoom 차이로 생기는 1% 안팎의 미세한 배율 차이를 맞추는 데 쓴다.
// 데이터가 없는 곳(화면 밖)은 -1.
function measureUnifiedInkOf(canon, wTarget, kx, ry, floor) {
  const key = wTarget + "|" + kx.toFixed(4) + "|" + ry.toFixed(4) + "|" + floor;
  if (canon.__uni && canon.__uni.key === key) return canon.__uni.arr;

  const wB = canon.width || 0;
  const hB = canon.height || MEASURE_CANON_H;
  const rgba = canon.rgba;
  const out = new Float32Array(wTarget * hB).fill(-1);
  const yOff = MEASURE_TOP_PAD * (1 - ry);
  const cx = (wTarget - 1) / 2;
  const inkAt = (x, y) => {
    const p = (y * wB + x) * 4;
    return (255 - Math.max(rgba[p], rgba[p + 1], rgba[p + 2])) / 255;
  };

  for (let y = 0; y < hB; y++) {
    const yb = y * ry + yOff;
    if (yb < 0 || yb > hB - 1) continue;
    const y0 = Math.floor(yb);
    const y1 = Math.min(hB - 1, y0 + 1);
    const ty = yb - y0;

    for (let x = 0; x < wTarget; x++) {
      const xb = (x - cx) * kx + cx;
      if (xb < 0 || xb > wB - 1) continue;
      const x0 = Math.floor(xb);
      const x1 = Math.min(wB - 1, x0 + 1);
      const tx = xb - x0;
      const v0 = inkAt(x0, y0) + (inkAt(x1, y0) - inkAt(x0, y0)) * tx;
      const v1 = inkAt(x0, y1) + (inkAt(x1, y1) - inkAt(x0, y1)) * tx;
      const v = (v0 + (v1 - v0) * ty) - floor;
      out[y * wTarget + x] = v > 0 ? v : 0;
    }
  }

  canon.__uni = { key, arr: out };
  return out;
}

// 재생 커서를 지운 열(또는 커서 잔상이 있던 열)을 표준 좌표에서 표시한다.
// 양쪽 마디의 것을 합집합으로 빼서, 커서가 지나간 자리의 잔상 때문에 같은 마디가 달라 보이지 않게 한다.
function measureCursorMaskPx(canon, kx, wTarget) {
  const mask = new Uint8Array(wTarget);
  const cols = Array.isArray(canon.cursorCols) ? canon.cursorCols : [];
  for (let i = 0; i < cols.length; i++) {
    const a = Math.floor((cols[i][0] - 4) / kx) - 2;
    const b = Math.ceil((cols[i][1] + 4) / kx) + 2;
    for (let x = Math.max(0, a); x <= Math.min(wTarget - 1, b); x++) mask[x] = 1;
  }
  return mask;
}

// 정렬된 두 잉크 배열을 8×8px 블록으로 나눠 차이를 계산한다.
//  - l1: 전체 잉크 대비 차이 비율 (diffTol 이하는 무시)
//  - maxBlock: 가장 많이 다른 블록의 상대 차이, ratio: maxBlock / mean (국소 차이 집중도)
//  - strongCount: |Δ| > strongDelta 인 픽셀 수 (진짜 다른 프렛 숫자·코드에서 크게 튄다)
function measurePixelStats(a, b, w, h, maskA, maskB, dx, dy, opts) {
  const BL = 8;
  const tol = opts.diffTol;
  const strongDelta = opts.strongDelta;
  const ratioFloor = opts.ratioFloor;
  const blockMinInk = opts.blockMinInk;
  const margin = opts.edgeMargin;
  const blockEdgeMargin = Number.isFinite(opts.blockEdgeMargin) ? opts.blockEdgeMargin : 10;
  const x0 = margin;
  const x1 = w - 1 - margin;
  const y0 = 1;
  const y1 = h - 2;
  let maxBlock = 0;
  let sumD = 0;
  let blocks = 0;
  let sumAbs = 0;
  let sumMax = 0;
  let strongCount = 0;

  for (let by = y0; by < y1; by += BL) {
    const byEnd = Math.min(y1, by + BL);
    for (let bx = x0; bx < x1; bx += BL) {
      const bxEnd = Math.min(x1, bx + BL);
      let sa = 0;
      let sm = 0;

      for (let y = by; y < byEnd; y++) {
        const sy = y + dy;
        const iy = Math.floor(sy);
        const fy = sy - iy;
        if (iy < 0 || iy + 1 >= h) continue;
        const r0 = iy * w;
        const r1 = (iy + 1) * w;

        for (let x = bx; x < bxEnd; x++) {
          if (maskA[x]) continue;
          const sx = x + dx;
          const colB = Math.round(sx);
          if (colB >= 0 && colB < w && maskB[colB]) continue;
          const ix = Math.floor(sx);
          if (ix < 0 || ix + 1 >= w) continue;
          const fx = sx - ix;

          const b00 = b[r0 + ix];
          const b10 = b[r0 + ix + 1];
          if (b00 < 0 || b10 < 0) continue;
          const b01 = b[r1 + ix];
          const b11 = b[r1 + ix + 1];
          if (b01 < 0 || b11 < 0) continue;

          const u = b00 + (b10 - b00) * fx;
          const v = b01 + (b11 - b01) * fx;
          const vb = u + (v - u) * fy;
          const va = a[y * w + x];
          const ad = va > vb ? va - vb : vb - va;

          if (ad > strongDelta) strongCount++;
          const d = ad - tol;
          if (d > 0) sa += d;
          sm += va > vb ? va : vb;
        }
      }

      if (sm <= 0) continue;
      sumAbs += sa;
      sumMax += sm;
      if (sm < blockMinInk) continue;
      // 마디 좌우 끝 마디선 조각이 걸린 가장자리 블록은 국소 최대(maxBlock)에서 제외
      if (bx < blockEdgeMargin || bxEnd > w - blockEdgeMargin) continue;
      const d = sa / sm;
      blocks++;
      sumD += d;
      if (d > maxBlock) maxBlock = d;
    }
  }

  const mean = blocks > 0 ? sumD / blocks : 0;
  return {
    l1: sumMax > 0 ? sumAbs / sumMax : 0,
    maxBlock,
    mean,
    ratio: maxBlock / Math.max(ratioFloor, mean),
    strongCount,
    blocks
  };
}

// 미세 격자(224×144)를 A 의 정규화 좌표로 옮긴다 (대략 정렬·배율 추정용, 빠름).
// rx: 가로 배율 (미세 격자 가운데 기준), ry: 세로 배율 (오선 위 기준점 고정)
function measureFineUnified(canon, rx, ry) {
  const fine = canon.signature.fine;
  const FW = MEASURE_FINE_W;
  const FH = MEASURE_FINE_H;
  const dRow = MEASURE_CANON_H / FH;
  const topRow = MEASURE_TOP_PAD / dRow;
  const rowShift = topRow * (1 - ry);
  const cxF = (FW - 1) / 2;
  const g = new Float32Array(FW * FH);
  const validRows = new Uint8Array(FH);
  const validCols = new Uint8Array(FW);

  for (let y = 0; y < FH; y++) {
    const yb = y * ry + rowShift;
    if (yb < 0 || yb > FH - 1) continue;
    const y0 = Math.floor(yb);
    const y1 = Math.min(FH - 1, y0 + 1);
    const ty = yb - y0;
    validRows[y] = 1;
    const r0 = y0 * FW;
    const r1 = y1 * FW;
    const ro = y * FW;

    for (let x = 0; x < FW; x++) {
      const xb = (x - cxF) * rx + cxF;
      if (xb < 0 || xb > FW - 1) continue;
      validCols[x] = 1;
      const x0 = Math.floor(xb);
      const x1 = Math.min(FW - 1, x0 + 1);
      const tx = xb - x0;
      const v0 = fine[r0 + x0] + (fine[r0 + x1] - fine[r0 + x0]) * tx;
      const v1 = fine[r1 + x0] + (fine[r1 + x1] - fine[r1 + x0]) * tx;
      g[ro + x] = (v0 + (v1 - v0) * ty) / 255;
    }
  }

  return { g, validRows, validCols };
}

function measureFineCursorMask(canon, rx) {
  const FW = MEASURE_FINE_W;
  const mask = new Uint8Array(FW);
  const cols = Array.isArray(canon.cursorCols) ? canon.cursorCols : [];
  const w = canon.width || FW;
  for (let i = 0; i < cols.length; i++) {
    const a = (cols[i][0] - 4) * FW / w / rx - 1;
    const b = (cols[i][1] + 4) * FW / w / rx + 1;
    for (let x = Math.max(0, Math.floor(a)); x <= Math.min(FW - 1, Math.ceil(b)); x++) mask[x] = 1;
  }
  return mask;
}

// 미세 격자 배열 g 를 (x+fx, y+fy) 위치에서 이중선형 보간해 읽는다. 범위 밖은 -1.
function measureSampleFine(g, validRows, x, y, fx, fy) {
  const FW = MEASURE_FINE_W;
  const FH = MEASURE_FINE_H;
  const sx = x + fx;
  const sy = y + fy;
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  if (x0 < 0 || x0 + 1 >= FW || y0 < 0 || y0 + 1 >= FH) return -1;
  if (!validRows[y0] || !validRows[y0 + 1]) return -1;
  const tx = sx - x0;
  const ty = sy - y0;
  const a = g[y0 * FW + x0] + (g[y0 * FW + x0 + 1] - g[y0 * FW + x0]) * tx;
  const b = g[(y0 + 1) * FW + x0] + (g[(y0 + 1) * FW + x0 + 1] - g[(y0 + 1) * FW + x0]) * tx;
  return a + (b - a) * ty;
}

// 겹침(fuzzy) 판정에서 노이즈 한 마디에 허용하는 완화 기준
function measureRelaxedThresholds(opts) {
  return {
    l1Max: Math.min(MEASURE_RELAXED_CAPS.l1Max, opts.l1Max * 1.8),
    maxBlockMax: Math.min(MEASURE_RELAXED_CAPS.maxBlockMax, opts.maxBlockMax * 1.4),
    ratioMax: Math.min(MEASURE_RELAXED_CAPS.ratioMax, opts.ratioMax * 1.4),
    strongMax: Math.max(opts.strongMax, Math.min(MEASURE_RELAXED_CAPS.strongMax, Math.round(opts.strongMax * 2.5)))
  };
}

/**
 * 두 마디를 픽셀 단위로 비교한다.
 * 반환: { level: 2(일치) | 1(노이즈 의심 — 완화 기준만 만족) | 0(다름), ok, relaxedOk,
 *         l1, maxBlock, mean, ratio, strongCount, blocks, dx, dy, ncc, reason }
 */
function measureCompare(canonA, canonB, options) {
  const opts = Object.assign({
    blockMinInk: 4,
    strongDelta: MEASURE_MATCH_DEFAULTS.strongDelta,
    ratioFloor: MEASURE_MATCH_DEFAULTS.ratioFloor,
    diffTol: MEASURE_MATCH_DEFAULTS.diffTol,
    floor: MEASURE_MATCH_DEFAULTS.floor,
    widthTolerance: MEASURE_MATCH_DEFAULTS.widthTolerance,
    l1Max: MEASURE_MATCH_DEFAULTS.l1Max,
    maxBlockMax: MEASURE_MATCH_DEFAULTS.maxBlockMax,
    ratioMax: MEASURE_MATCH_DEFAULTS.ratioMax,
    strongMax: MEASURE_MATCH_DEFAULTS.strongMax,
    alignCoarseX: MEASURE_MATCH_DEFAULTS.alignCoarseX,
    alignCoarseY: MEASURE_MATCH_DEFAULTS.alignCoarseY,
    alignPx: MEASURE_MATCH_DEFAULTS.alignPx,
    edgeMargin: MEASURE_MATCH_DEFAULTS.edgeMargin,
    blockEdgeMargin: MEASURE_MATCH_DEFAULTS.blockEdgeMargin
  }, options || {});

  const fail = (reason, extra) => Object.assign({
    ok: false, relaxedOk: false, level: 0, reason, ncc: 0,
    l1: 1, maxBlock: 1, mean: 0, ratio: 0, strongCount: 0, blocks: 0
  }, extra || {});

  if (!canonA || !canonB || !canonA.signature || !canonB.signature) return fail("no-signature");
  const sa = canonA.signature;
  const sb = canonB.signature;

  if (!sa.fine || !sb.fine || sa.fine.length !== MEASURE_FINE_W * MEASURE_FINE_H || sb.fine.length !== MEASURE_FINE_W * MEASURE_FINE_H) {
    return fail("no-fine");
  }

  const wA = canonA.width || 0;
  const wB = canonB.width || 0;
  if (!(wA > 0) || !(wB > 0)) return fail("no-width");
  if (Math.abs(wA - wB) / Math.max(wA, wB) > opts.widthTolerance) return fail("width");

  // 완전히 같은 픽셀(같은 배열을 공유하는 사본 포함)이면 계산 없이 바로 일치
  if (canonA === canonB || (canonA.rgba === canonB.rgba && wA === wB)) {
    return {
      ok: true, relaxedOk: true, level: 2, reason: "match-identical", ncc: 1,
      l1: 0, maxBlock: 0, mean: 0, ratio: 0, strongCount: 0, blocks: 0,
      dx: 0, dy: 0, kx: 1, coarseL1: 0
    };
  }

  const hA = canonA.height || MEASURE_CANON_H;

  const floor = opts.floor;
  const a = measureInkOf(canonA, floor);
  const maskA = measureCursorMaskPx(canonA, 1, wA);

  // 1) 미세 격자(224×144)에서 대략적인 가로·세로 밀림을 찾는다 (실제 마디선 검출 흔들림 ±4×±2칸)
  const FW = MEASURE_FINE_W;
  const FH = MEASURE_FINE_H;
  const bU = measureFineUnified(canonB, 1, 1);
  const aFine = new Float32Array(FW * FH);
  const bFine = new Float32Array(FW * FH);
  for (let i = 0; i < aFine.length; i++) {
    const va = sa.fine[i] / 255 - floor;
    aFine[i] = va > 0 ? va : 0;
    const vb = bU.g[i] - floor;
    bFine[i] = vb > 0 ? vb : 0;
  }
  const maskFA = measureFineCursorMask(canonA, 1);

  // 후보를 (0,0)에 가까운 순으로 본다 — 손실이 같은 동률이면 '덜 움직인' 정렬을 고른다
  // (성긴 마디는 1칸 밀어도 허용 오차 안에 들어와 손실이 0으로 같아질 수 있다)
  const coarseOffsets = [];
  for (let dy = -opts.alignCoarseY; dy <= opts.alignCoarseY; dy++) {
    for (let dx = -opts.alignCoarseX; dx <= opts.alignCoarseX; dx++) {
      coarseOffsets.push([dx, dy, dx * dx + dy * dy]);
    }
  }
  coarseOffsets.sort((p, q) => p[2] - q[2]);

  // 미세 격자에서 (dx, dy) 밀림 + (rx) 가로 배율의 손실을 계산한다 (가운데 기준 배율)
  // 미세 격자에서 (dx, dy) 만큼 밀었을 때의 정렬 손실 (대략 위치용)
  const fineLoss = (dx, dy) => {
    let sA = 0;
    let sM = 0;
    for (let y = 0; y < FH; y++) {
      if (!bU.validRows[y]) continue;
      for (let x = 2; x < FW - 2; x += 2) {
        if (maskFA[x]) continue;
        const vb = measureSampleFine(bFine, bU.validRows, x, y, dx, dy);
        if (vb < 0) continue;
        const va = aFine[y * FW + x];
        const d = Math.abs(va - vb) - opts.diffTol;
        if (d > 0) sA += d;
        sM += va > vb ? va : vb;
      }
    }
    return sM > 0 ? sA / sM : 1;
  };

  let cBest = { l: Infinity, fx: 0, fy: 0 };
  for (const [dx, dy] of coarseOffsets) {
    const loss = fineLoss(dx, dy);
    if (loss < cBest.l) cBest = { l: loss, fx: dx, fy: dy };
  }

  // 2) 미세한 가로 배율 차이 보정 (1px 해상도 열 프로파일 사용):
  //    마디선 검출 오차·zoom 차이로 같은 마디가 0.3~1%가량 다르게 잘릴 수 있다.
  //    미세 격자는 해상도가 낮아 이 차이를 잘 못 가리므로, 표준 캔버스의 1px 열별 잉크 합(세로 프로파일)으로
  //    배율(±2%)과 그에 맞는 가로 밀림(px)을 함께 찾는다.
  const colA = new Float32Array(wA);
  for (let y = 0; y < hA; y++) {
    const r = y * wA;
    for (let x = 0; x < wA; x++) colA[x] += a[r + x];
  }
  const hB = canonB.height || MEASURE_CANON_H;
  const colB = new Float32Array(wB);
  {
    const rgbaB = canonB.rgba;
    for (let y = 0; y < hB; y++) {
      const r = y * wB;
      for (let x = 0; x < wB; x++) {
        const p = (r + x) * 4;
        const v = (255 - Math.max(rgbaB[p], rgbaB[p + 1], rgbaB[p + 2])) / 255 - floor;
        if (v > 0) colB[x] += v;
      }
    }
  }
  const cxP = (wA - 1) / 2;
  const profileCost = (dxPx, rx) => {
    let sA = 0;
    let sM = 0;
    for (let x = 4; x < wA - 4; x++) {
      const va = colA[x];
      const xb = ((x + dxPx) - cxP) * rx + cxP;
      let v = 0;
      if (xb >= 0) {
        const i0 = Math.floor(xb);
        if (i0 < wB - 1) {
          const f = xb - i0;
          v = colB[i0] + (colB[i0 + 1] - colB[i0]) * f;
        } else if (i0 === wB - 1) {
          v = colB[i0];
        } else {
          // 비교할 데이터가 없는 열(잘려 나간 부분): 0으로 보고 손실에 반영
          v = 0;
        }
      }
      const mx = va > v ? va : v;
      const d = Math.abs(va - v) - 0.02 * mx;
      if (d > 0) sA += d;
      sM += mx;
    }
    return sM > 0 ? sA / sM : 1;
  };
  const cellX = wA / FW;
  const cellY = hA / FH;
  let kx = 1;
  let gx = cBest.fx * cellX;
  {
    const baseDx = Math.round(cBest.fx * cellX);
    // 후보 가로 밀림(px): 미세 격자 추정값 주변 ±10px + 0 주변 ±6px (동률이면 0에 가까운 쪽)
    const dxCands = [];
    const seen = {};
    for (let d = 0; d <= 10; d++) {
      for (const s of (d === 0 ? [0] : [-d, d])) {
        const v1 = baseDx + s;
        if (!seen[v1] && Math.abs(v1) <= 16) { seen[v1] = 1; dxCands.push(v1); }
      }
    }
    for (let d = 0; d <= 6; d++) {
      for (const s of (d === 0 ? [0] : [-d, d])) {
        if (!seen[s]) { seen[s] = 1; dxCands.push(s); }
      }
    }
    const rxList = [1.0, 1.004, 0.996, 1.008, 0.992, 1.012, 0.988, 1.016, 0.984, 1.02, 0.98];
    let best = { l: Infinity, rx: 1, dx: 0 };
    for (let i = 0; i < rxList.length; i++) {
      const rx = rxList[i];
      for (let k = 0; k < dxCands.length; k++) {
        const loss = profileCost(dxCands[k], rx);
        if (loss < best.l - 1e-9) best = { l: loss, rx, dx: dxCands[k] };
      }
    }
    const refine = [best.rx - 0.003, best.rx - 0.0015, best.rx + 0.0015, best.rx + 0.003];
    for (let i = 0; i < refine.length; i++) {
      const rx = refine[i];
      for (let d = -1; d <= 1; d++) {
        const loss = profileCost(best.dx + d, rx);
        if (loss < best.l - 1e-9) best = { l: loss, rx, dx: best.dx + d };
      }
    }
    // 배율이 사실상 1이면 보정하지 않는다 (불필요한 재샘플링 방지)
    kx = Math.abs(best.rx - 1) < 0.0008 ? 1 : best.rx;
    gx = best.dx;
  }

  const b = measureUnifiedInkOf(canonB, wA, kx, 1, floor);
  const maskB = measureCursorMaskPx(canonB, 1, wA);
  const margin = opts.edgeMargin;

  const diffTol = opts.diffTol;

  // 3) 세로 밀림 추정: 1px 행별 잉크 합(가로 프로파일)으로 dy 를 고른다 (가로 배율·밀림과 독립)
  const rowA = new Float32Array(hA);
  for (let y = 0; y < hA; y++) {
    const r = y * wA;
    let sm = 0;
    for (let x = 0; x < wA; x++) sm += a[r + x];
    rowA[y] = sm;
  }
  const rowB = new Float32Array(hB);
  for (let y = 0; y < hB; y++) {
    const r = y * wA;
    let sm = 0;
    for (let x = 0; x < wA; x++) {
      const v = b[r + x];
      if (v >= 0) sm += v;
    }
    rowB[y] = sm;
  }
  const rowProfileCost = dyPx => {
    let sA = 0;
    let sM = 0;
    for (let y = 1; y < hA - 1; y++) {
      const va = rowA[y];
      const yy = y + dyPx;
      const v = (yy >= 0 && yy < hB) ? rowB[yy] : 0;
      const mx = va > v ? va : v;
      const d = Math.abs(va - v) - 0.02 * mx;
      if (d > 0) sA += d;
      sM += mx;
    }
    return sM > 0 ? sA / sM : 1;
  };
  const gy0 = Math.round(cBest.fy * cellY);
  const dyCands = [];
  {
    const seenDy = {};
    for (let d = 0; d <= 8; d++) {
      for (const sg of (d === 0 ? [0] : [-d, d])) {
        const v1 = gy0 + sg;
        if (!seenDy[v1] && Math.abs(v1) <= 14) { seenDy[v1] = 1; dyCands.push(v1); }
      }
    }
    for (let d = 0; d <= 8; d++) {
      for (const sg of (d === 0 ? [0] : [-d, d])) {
        if (!seenDy[sg]) { seenDy[sg] = 1; dyCands.push(sg); }
      }
    }
  }
  let gy = gy0;
  {
    let bestRow = { l: Infinity, dy: gy0 };
    for (let i = 0; i < dyCands.length; i++) {
      const loss = rowProfileCost(dyCands[i]);
      if (loss < bestRow.l - 1e-9) bestRow = { l: loss, dy: dyCands[i] };
    }
    gy = bestRow.dy;
  }

  // 4) 1px 해상도에서 미세 정렬 (가로 ±1px, 세로 ±1px → 0.5px 단위)
  //    샘플링: 모든 행을 보고 가로는 2칸 간격(행마다 홀짝을 바꿔 모든 열을 고루 봄) — 1px 밀림도 놓치지 않는다
  const pxLossInt = (dx, dy) => {
    let sA = 0;
    let sM = 0;
    for (let y = 1; y < hA - 1; y++) {
      const yy = y + dy;
      if (yy < 0 || yy >= hA) continue;
      const row = yy * wA;
      const xStart = margin + (y & 1);
      for (let x = xStart; x < wA - margin; x += 2) {
        if (maskA[x]) continue;
        const xx = x + dx;
        if (xx < 0 || xx >= wA) continue;
        const vb = b[row + xx];
        if (vb < 0) continue;
        const va = a[y * wA + x];
        const d = Math.abs(va - vb) - diffTol;
        if (d > 0) sA += d;
        sM += va > vb ? va : vb;
      }
    }
    return sM > 0 ? sA / sM : 1;
  };
  const pxLossFrac = (dx, dy) => {
    let sA = 0;
    let sM = 0;
    for (let y = 1; y < hA - 1; y++) {
      const xStart = margin + (y & 1);
      for (let x = xStart; x < wA - margin; x += 2) {
        if (maskA[x]) continue;
        const sx = x + dx;
        const sy = y + dy;
        const ix = Math.floor(sx);
        const iy = Math.floor(sy);
        if (ix < 0 || iy < 0 || ix + 1 >= wA || iy + 1 >= hA) continue;
        const b00 = b[iy * wA + ix]; if (b00 < 0) continue;
        const b10 = b[iy * wA + ix + 1]; if (b10 < 0) continue;
        const b01 = b[(iy + 1) * wA + ix]; if (b01 < 0) continue;
        const b11 = b[(iy + 1) * wA + ix + 1]; if (b11 < 0) continue;
        const fx = sx - ix;
        const fy = sy - iy;
        const u = b00 + (b10 - b00) * fx;
        const v = b01 + (b11 - b01) * fx;
        const vb = u + (v - u) * fy;
        const va = a[y * wA + x];
        const d = Math.abs(va - vb) - diffTol;
        if (d > 0) sA += d;
        sM += va > vb ? va : vb;
      }
    }
    return sM > 0 ? sA / sM : 1;
  };
  const pxLoss = (dx, dy) => {
    if (Number.isInteger(dx) && Number.isInteger(dy)) return pxLossInt(dx, dy);
    return pxLossFrac(dx, dy);
  };

  let best = { l: Infinity, dx: 0, dy: 0 };
  const bx0 = Math.round(gx);
  const by0 = Math.round(gy);
  const pxOffsets = [[0, 0], [0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]];
  for (const [ox, oy] of pxOffsets) {
    const l = pxLossInt(bx0 + ox, by0 + oy);
    if (l < best.l - 1e-9) best = { l, dx: bx0 + ox, dy: by0 + oy };
  }
  const ibx = best.dx;
  const iby = best.dy;
  const subOffsets = [[0, 0], [0, -0.5], [0, 0.5], [-0.5, 0], [0.5, 0], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]];
  for (const [ox, oy] of subOffsets) {
    const l = pxLossFrac(ibx + ox, iby + oy);
    if (l < best.l - 1e-9) best = { l, dx: ibx + ox, dy: iby + oy };
  }

  const st = measurePixelStats(a, b, wA, hA, maskA, maskB, best.dx, best.dy, opts);
  const strictOk =
    st.l1 <= opts.l1Max &&
    st.maxBlock <= opts.maxBlockMax &&
    st.ratio <= opts.ratioMax &&
    st.strongCount <= opts.strongMax;
  const rel = measureRelaxedThresholds(opts);
  const relaxedOk =
    st.l1 <= rel.l1Max &&
    st.maxBlock <= rel.maxBlockMax &&
    st.ratio <= rel.ratioMax &&
    st.strongCount <= rel.strongMax;

  const coarse = measureBestShift(sa, sb);
  const ncc = coarse ? coarse.ncc : 0;

  let reason = "match";
  if (!strictOk) {
    if (st.strongCount > opts.strongMax) reason = "strong-diff";
    else if (st.maxBlock > opts.maxBlockMax) reason = "local-diff";
    else if (st.l1 > opts.l1Max) reason = "l1";
    else if (st.ratio > opts.ratioMax) reason = "ratio";
    else reason = "diff";
  }

  return Object.assign({}, st, {
    ok: strictOk,
    relaxedOk,
    level: strictOk ? 2 : (relaxedOk ? 1 : 0),
    reason: strictOk ? "match" : (relaxedOk ? "match-relaxed" : reason),
    dx: best.dx,
    dy: best.dy,
    kx,
    coarseL1: cBest.l,
    ncc
  });
}

/**
 * 두 마디가 '같은 마디'인지 판정한다.
 *  - 정렬 후에도 국소 잉크 차이가 뚜렷한 다른 마디(프렛 숫자 2↔3, 0↔8, 코드 C↔Cadd9)는 분리되고,
 *  - 같은 마디의 미세 흔들림(±2~3px 시프트, 폭 ±4~8% 변동, 압축 잡음, 커서 잔상)은 통과한다.
 * 반환값의 relaxedOk/level(1)은 '노이즈 의심' 수준 (겹침 정렬에서 한 마디까지 완화 허용용).
 */
function measuresMatch(canonA, canonB, options) {
  return measureCompare(canonA, canonB, options);
}

// 마디 하나가 하이라이트된 정도(재생 위치 추정용)
function measureHighlightIndex(list) {
  let index = -1;
  let best = 0;

  for (let i = 0; i < list.length; i++) {
    const t = Number.isFinite(list[i].tintFraction) ? list[i].tintFraction : 0;
    if (t > best) { best = t; index = i; }
  }

  return best >= 0.15 ? index : -1;
}

function measureCursorCount(measure) {
  if (Number.isFinite(measure.cursorCount)) return measure.cursorCount;
  if (Array.isArray(measure.cursorCols)) return measure.cursorCols.length;
  return 0;
}

/**
 * 프레임별 마디 목록(frameLists: [[measure...], ...], 시간 순서)을 안전하게 이어 붙여
 * 전체 마디 순서를 만든다.
 *
 * 핵심 원칙: '전역 중복 제거'를 하지 않는다. 다른 시간대에 다시 나오는 반복 마디는 절대 지우지 않는다.
 *  1) 같은 화면(직전 화면과 마디 1:1 일치, 하이라이트·커서만 이동): 새로 추가하지 않고
 *     하이라이트·커서가 가장 적은 깨끗한 사본으로 제자리 교체(in-place upgrade)만 한다.
 *     노이즈로 1개 마디가 흐려져도(완화 기준) 같은 화면으로 본다.
 *     단, 재생 위치가 이 화면의 '마지막 마디'까지 갔다가 '처음 마디'로 되돌아간 확실한 경우(1절→2절 반복)만
 *     새 반복 구간으로 보고 전부 추가한다. 중간의 하이라이트 튐(2→1→2)은 반복으로 보지 않는다.
 *  2) 더 짧은 프레임이 직전 화면의 일부(부분집합)와 일치하면 같은 화면의 일부만 인식된 조각으로 보고 합친다.
 *  3) 스크롤 겹침: 직전 화면 tail과 현재 프레임 head가 겹치는 최장 k개 마디만 합치고 나머지는 순서대로 추가.
 *     k≥3 이면 양 끝 앵커를 포함해 k-1개가 일치하고 나머지 한 마디가 완화 기준이면(노이즈·커서 열화) 겹침으로 인정.
 *  4) 화면 전환(페이지 넘김 등): 겹침이 없으면 반복 마디가 포함돼 있어도 현재 프레임의 모든 마디를 순서대로 추가.
 *  5) 전환 중 잡힌 더 짧은 프레임(직전 화면과 이어지지 않음)은 다음 프레임이 확인할 때까지 보류(pending)하고,
 *     다음 프레임이 직전 화면과 이어지면 노이즈로 보고 버린다. 아니면 실제 짧은 페이지로 확정한다.
 */
function assembleMeasureSequence(frameLists, options) {
  const opts = Object.assign({
    keepAll: false,
    mergeSameScreen: true,
    mergeOverlap: true,
    preserveRepeats: true
  }, options || {});

  const matchOpts = Object.assign({}, MEASURE_MATCH_DEFAULTS);
  const MATCH_KEYS = [
    "floor", "diffTol", "widthTolerance", "l1Max", "maxBlockMax", "ratioMax", "ratioFloor",
    "strongMax", "strongDelta", "alignCoarseX", "alignCoarseY", "alignPx", "edgeMargin", "blockMinInk", "blockEdgeMargin"
  ];
  for (let i = 0; i < MATCH_KEYS.length; i++) {
    const key = MATCH_KEYS[i];
    if (opts[key] !== undefined) matchOpts[key] = opts[key];
  }

  const slots = [];
  const stats = {
    frames: frameLists.length,
    framesWithMeasures: 0,
    emptyFrames: 0,
    duplicateFrames: 0,
    duplicatesRemoved: 0,
    sameScreenMergedFrames: 0,
    sameScreenMergedMeasures: 0,
    fuzzySameScreenFrames: 0,
    partialFrames: 0,
    partialMergedMeasures: 0,
    overlapMergedFrames: 0,
    overlapMergedMeasures: 0,
    fuzzyOverlapFrames: 0,
    fuzzyOverlapMeasures: 0,
    transientFrames: 0,
    transientMeasures: 0,
    repeatRestarts: 0,
    screenChanges: 0,
    newMeasuresAdded: 0,
    totalFrameMeasures: 0,
    cleanerCopiesUsed: 0,
    uniqueMeasures: 0,
    cleanedHighlightMeasures: 0,
    fadeFramesSkipped: 0,
    fadeMeasuresSkipped: 0
  };

  // 페이드 인/아웃 프레임 거르기: 프레임 평균 밝기가 전체 중앙값의 fadeBrightnessRatio 배보다
  // 어두우면 페이드 중간 프레임으로 보고 건너뛴다. 밝기가 고르게 낮은 다크 테마 악보는
  // 중앙값도 낮아서 걸리지 않는다(frameBrightness 가 넘어올 때만 동작).
  const frameBrightness = Array.isArray(opts.frameBrightness) ? opts.frameBrightness : null;
  let fadeBrightnessCut = -1;
  if (frameBrightness && opts.fadeFilter !== false) {
    const vals = frameBrightness.filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
    if (vals.length >= 4) {
      const median = vals[vals.length >> 1];
      const ratio = Number.isFinite(opts.fadeBrightnessRatio) ? opts.fadeBrightnessRatio : 0.95;
      fadeBrightnessCut = median * ratio;
    }
  }

  // 같은 (마디, 마디) 쌍은 한 번만 픽셀 비교한다 (겹침 후보 탐색에서 같은 쌍을 여러 번 묻는다)
  const cmpCache = new Map();
  const uidMap = new WeakMap();
  let uidSeq = 0;
  const uidOf = canon => {
    let id = uidMap.get(canon);
    if (id === undefined) {
      id = ++uidSeq;
      uidMap.set(canon, id);
    }
    return id;
  };
  const compare = (a, b) => {
    const key = uidOf(a) + "|" + uidOf(b);
    let res = cmpCache.get(key);
    if (!res) {
      res = measureCompare(a, b, matchOpts);
      cmpCache.set(key, res);
    }
    return res;
  };
  const levelOf = (a, b) => compare(a, b).level;

  const appendAll = list => {
    const refs = [];
    for (const measure of list) {
      const slot = { measure };
      slots.push(slot);
      refs.push(slot);
      stats.newMeasuresAdded++;
    }
    return refs;
  };

  const upgradeSlot = (slot, candidate) => {
    const cur = slot.measure;
    const curTint = Number.isFinite(cur.tintFraction) ? cur.tintFraction : 0;
    const candTint = Number.isFinite(candidate.tintFraction) ? candidate.tintFraction : 0;
    const tintBetter = candTint < curTint * 0.6 && curTint - candTint >= 0.03;
    const cursorBetter = candTint <= curTint + 0.01 && measureCursorCount(candidate) < measureCursorCount(cur);

    if (tintBetter || cursorBetter) {
      slot.measure = candidate;
      stats.cleanerCopiesUsed++;
      return true;
    }

    return false;
  };

  // 현재 기준 화면(run): 직전에 확정된 화면의 마디 목록·슬롯·재생 위치 추적
  let run = null;

  const startRun = (list, refs, highlight) => {
    run = {
      // 기준 화면의 대표 마디는 슬롯에 남아 있는 '가장 깨끗한 사본'을 쓴다
      // (하이라이트·커서가 남은 사본을 기준으로 삼으면 다음 프레임과의 비교가 흔들린다)
      list: refs.map(ref => ref.measure),
      refs: refs.slice(),
      viewMaxHighlight: highlight,
      prevHighlight: highlight
    };
  };

  // 1:1 같은 화면 판정 — 모두 완화 기준 이상이고, '일치(2)'가 전부이거나 노이즈 1개(1)만 섞인 경우
  const sameScreenCheck = (runList, list) => {
    const n = list.length;
    const levels = new Array(n);
    let strict = 0;
    let relaxed = 0;
    for (let i = 0; i < n; i++) {
      const lv = levelOf(runList[i], list[i]);
      levels[i] = lv;
      if (lv === 2) strict++;
      else if (lv === 1) relaxed++;
      else return { ok: false, exact: false, fuzzy: false, levels };
    }
    const exact = strict === n;
    const fuzzy = !exact && (n === 1 ? relaxed <= 1 : (strict >= n - 1 && relaxed <= 1));
    return { ok: exact || fuzzy, exact, fuzzy, levels };
  };

  // 더 짧은 프레임이 기존 화면의 일부(순서 유지 부분집합)와 일치하는지 → 매핑 배열 또는 null
  const matchSubsequence = (runList, list) => {
    const rLen = runList.length;
    const n = list.length;
    if (n >= rLen || n < 1) return null;
    const map = new Array(n).fill(-1);
    let j = 0;
    let strict = 0;
    let relaxed = 0;
    for (let i = 0; i < n; i++) {
      let found = -1;
      for (let k = j; k < rLen; k++) {
        const lv = levelOf(runList[k], list[i]);
        if (lv >= 1) {
          found = k;
          if (lv === 2) strict++;
          else relaxed++;
          break;
        }
      }
      if (found < 0) return null;
      map[i] = found;
      j = found + 1;
    }
    if (relaxed > 1) return null;
    if (n >= 2 && strict < n - 1) return null;
    // 단일 마디 조각은 '일치(level 2)'여야만 같은 화면의 일부로 본다.
    // 비슷하지만 다른 다음 마디(한 음만 다른 반복 구간 등)가 완화 일치로 걸려
    // 새 마디를 통째로 잃는 것을 막는다 (실제 Off My Face 크롭 shift_right에서 확인).
    if (n === 1 && strict < 1) return null;
    return map;
  };

  // 스크롤 겹침: 기존 화면 tail 과 현재 프레임 head 의 최장 일치 k
  //  - k=1, k=2: 모든 마디가 '일치'하거나, '약한 완화' 일치여야 한다.
  //    약한 완화 = 강한 차이(strongCount)가 0이고 전체 차이 l1 이 표준 임계 이하인 경우.
  //    실제 영상에서 같은 마디의 마디선이 1~2px 다르게 잘리거나 서브픽셀 정렬이 어긋나면
  //    국소 블록 maxBlock 하나만 기준을 살짝 넘어(엄격 프리셋에서는 완화 상한 0.364 vs 0.366 처럼)
  //    level 1·0 이 되는데, 이런 '국소 경계 흔들림'을 겹침으로 인정한다. 프렛 숫자·코드가
  //    실제로 다른 마디(2↔3, 0↔8, C↔Cadd9)는 strongCount·l1 이 커서 여기 걸리지 않는다.
  //  - k≥3: 최소 k-1개가 '일치'하고 나머지 한 마디는 '노이즈 의심(완화)'까지 허용
  const isWeakRelaxed = cmp => cmp.strongCount === 0 && cmp.l1 <= matchOpts.l1Max;
  const findOverlap = (runList, list) => {
    const rLen = runList.length;
    const n = list.length;
    const maxK = Math.min(rLen, n);
    for (let k = maxK; k >= 1; k--) {
      let strict = 0;
      let relaxed = 0;
      let weakOk = true;
      let ok = true;
      for (let i = 0; i < k; i++) {
        const cmp = compare(runList[rLen - k + i], list[i]);
        if (cmp.level === 2) { strict++; continue; }
        const weak = isWeakRelaxed(cmp);
        if (cmp.level === 1 || (k <= 2 && weak)) {
          relaxed++;
          if (!weak) weakOk = false;
          continue;
        }
        ok = false;
        break;
      }
      if (!ok) continue;
      if (k <= 2) {
        if (weakOk) return { k, relaxedUsed: relaxed };
        continue;
      }
      if (strict >= k - 1 && relaxed <= 1) return { k, relaxedUsed: relaxed };
    }
    return null;
  };

  const mergeOverlapInto = (runObj, list, ov, curHl) => {
    const prevList = runObj.list;
    const prevRefs = runObj.refs;
    const k = ov.k;
    const n = list.length;
    const mergedRefs = [];
    const mergedRefList = [];

    for (let i = 0; i < k; i++) {
      const prevRef = prevList[prevList.length - k + i];
      const slot = prevRefs[prevList.length - k + i];
      // 다음 비교 기준은 '방금 프레임과 일치한 최신 사본'으로 갱신한다
      // (인쇄용 사본 slot.measure 는 깨끗한 사본 그대로 유지)
      mergedRefList.push(levelOf(prevRef, list[i]) >= 1 ? list[i] : prevRef);
      upgradeSlot(slot, list[i]);
      stats.duplicatesRemoved++;
      stats.overlapMergedMeasures++;
      mergedRefs.push(slot);
    }
    if (ov.relaxedUsed > 0) {
      stats.fuzzyOverlapFrames++;
      stats.fuzzyOverlapMeasures += k;
    }

    if (k < n) {
      stats.overlapMergedFrames++;
      for (let i = k; i < n; i++) {
        const slot = { measure: list[i] };
        slots.push(slot);
        mergedRefs.push(slot);
        mergedRefList.push(list[i]);
        stats.newMeasuresAdded++;
      }
    } else {
      // 현재 프레임 전체가 직전 화면 안에 이미 들어 있음(스크롤 되돌림 등)
      stats.duplicateFrames++;
    }

    const mappedMax = runObj.viewMaxHighlight >= k ? runObj.viewMaxHighlight - k : -1;
    const newMax = Math.max(curHl, mappedMax);
    run = {
      list: mergedRefList,
      refs: mergedRefs,
      viewMaxHighlight: newMax,
      prevHighlight: curHl >= 0 ? curHl : newMax
    };
  };

  // 현재 프레임이 기준 화면과 이어지는지 (같은 화면 / 부분 조각 / 스크롤 겹침 중 하나)
  const connectsToRun = list => {
    if (!run) return false;
    const rLen = run.list.length;
    const n = list.length;
    if (opts.mergeSameScreen) {
      if (n === rLen && sameScreenCheck(run.list, list).ok) return true;
      if (n < rLen && matchSubsequence(run.list, list)) return true;
    }
    if (opts.mergeOverlap && findOverlap(run.list, list)) return true;
    return false;
  };

  // 한 프레임을 실제로 반영한다
  const absorb = list => {
    stats.framesWithMeasures++;
    stats.totalFrameMeasures += list.length;

    if (!run) {
      const refs = appendAll(list);
      stats.screenChanges++;
      startRun(list, refs, measureHighlightIndex(list));
      return;
    }

    const curHl = measureHighlightIndex(list);
    const runList = run.list;
    const rLen = runList.length;
    const n = list.length;

    // 1) 같은 화면(1:1): 하이라이트·커서만 이동, 노이즈 한 마디까지 허용
    if (opts.mergeSameScreen && n === rLen) {
      const chk = sameScreenCheck(runList, list);
      if (chk.ok) {
        // 재생 위치가 이 화면의 '마지막 마디'까지 간 뒤 '처음 마디'로 되돌아간 확실한 경우만 새 반복 구간
        const wrapped = opts.preserveRepeats && n >= 2 && curHl === 0 && run.viewMaxHighlight >= n - 1;
        if (wrapped) {
          const refs = appendAll(list);
          stats.screenChanges++;
          stats.repeatRestarts++;
          startRun(list, refs, curHl);
          return;
        }
        for (let i = 0; i < n; i++) {
          upgradeSlot(run.refs[i], list[i]);
          stats.duplicatesRemoved++;
          stats.sameScreenMergedMeasures++;
        }
        stats.duplicateFrames++;
        stats.sameScreenMergedFrames++;
        if (chk.fuzzy) stats.fuzzySameScreenFrames++;
        // 다음 비교 기준: 방금 프레임과 일치한 마디(일치 또는 노이즈 의심)는 '가장 최근 사본'을 기준으로 삼는다.
        // 인쇄용 사본(slot.measure)은 하이라이트·커서가 적은 깨끗한 사본을 그대로 유지하지만,
        // 비교 기준까지 오래된 사본으로 두면 프레임마다 조금씩 다른 서브픽셀 렌더링·마디선 검출 오차 때문에
        // 같은 마디를 다른 마디로 오인해 중복 마디가 생긴다(실제 Off My Face 영상에서 확인).
        for (let i = 0; i < n; i++) if (chk.levels[i] >= 1) runList[i] = list[i];
        if (curHl >= 0) {
          run.prevHighlight = curHl;
          if (curHl > run.viewMaxHighlight) run.viewMaxHighlight = curHl;
        }
        return;
      }
    }

    // 2) 같은 화면의 일부만 인식된 조각 (더 짧은 프레임) — 기준 화면은 유지하고 사본만 갱신
    if (opts.mergeSameScreen && n < rLen) {
      const map = matchSubsequence(runList, list);
      if (map) {
        for (let i = 0; i < n; i++) {
          upgradeSlot(run.refs[map[i]], list[i]);
          stats.duplicatesRemoved++;
          stats.sameScreenMergedMeasures++;
        }
        stats.duplicateFrames++;
        stats.sameScreenMergedFrames++;
        stats.partialFrames++;
        stats.partialMergedMeasures += n;
        return;
      }
    }

    // 3) 스크롤 겹침 (직전 화면 tail ↔ 현재 head; k≥3 이면 노이즈 한 마디 허용)
    if (opts.mergeOverlap) {
      const ov = findOverlap(runList, list);
      if (ov) {
        mergeOverlapInto(run, list, ov, curHl);
        return;
      }
    }

    // 4) 화면이 통째로 바뀜(페이지 넘김 등): 반복 마디가 있어도 전부 순서대로 추가
    const refs = appendAll(list);
    stats.screenChanges++;
    startRun(list, refs, curHl);
  };

  // 짧은 프레임 보류(pending): 직전 화면과 이어지지 않는 더 짧은 프레임은 곧바로 추가하지 않고
  // 다음 프레임이 확인해 줄 때까지 기다린다.
  //  - 다음 프레임이 보류 직전 화면과 이어지면 → 보류 프레임은 화면 전환 중 잡힌 노이즈(버림)
  //  - 다음 프레임이 보류 프레임 자체와 이어지거나 다른 화면이면 → 실제 짧은 페이지로 확정
  let pending = null;

  for (let frameIdx = 0; frameIdx < frameLists.length; frameIdx++) {
    const rawList = frameLists[frameIdx];
    const list = Array.isArray(rawList) ? rawList : [];
    if (list.length === 0) {
      stats.emptyFrames++;
      continue;
    }

    // 페이드 인/아웃 중간 프레임은 어두워서 비교가 깨지므로 저장돼 있어도 거른다
    if (fadeBrightnessCut > 0) {
      const b = frameBrightness[frameIdx];
      if (Number.isFinite(b) && b < fadeBrightnessCut) {
        stats.fadeFramesSkipped++;
        stats.fadeMeasuresSkipped += list.length;
        continue;
      }
    }

    if (opts.keepAll) {
      stats.framesWithMeasures++;
      stats.totalFrameMeasures += list.length;
      appendAll(list);
      stats.screenChanges++;
      continue;
    }

    if (!run) {
      absorb(list);
      continue;
    }

    if (pending) {
      const pend = pending;
      pending = null;

      // 1) 다음 프레임이 보류 프레임 자체와 이어지면 → 보류 프레임은 실제 화면
      if (pend.list.length === list.length && sameScreenCheck(pend.list, list).ok) {
        absorb(pend.list);
        absorb(list);
        continue;
      }
      if (findOverlap(pend.list, list)) {
        absorb(pend.list);
        absorb(list);
        continue;
      }
      // 2) 다음 프레임이 보류 직전 화면과 이어지면 → 보류 프레임은 전환 중 노이즈
      if (connectsToRun(list)) {
        stats.transientFrames++;
        stats.transientMeasures += pend.list.length;
        absorb(list);
        continue;
      }
      // 3) 그 밖에는 보류 프레임을 실제 화면으로 확정하고 현재 프레임을 따로 처리
      absorb(pend.list);
      if (list.length < run.list.length && !connectsToRun(list)) {
        pending = { list };
        continue;
      }
      absorb(list);
      continue;
    }

    // 직전 화면보다 짧으면서 이어지지 않는 프레임은 보류 후 다음 프레임으로 확인
    if (list.length < run.list.length && !connectsToRun(list)) {
      pending = { list };
      continue;
    }
    absorb(list);
  }

  if (pending) absorb(pending.list);

  stats.uniqueMeasures = slots.length;

  let cleaned = 0;
  for (const slot of slots) {
    // 배경의 15% 이상이 색깔 하이라이트였던 마디 = 하이라이트를 걷어내고 출력한 마디
    if (slot.measure.tintFraction >= 0.15) cleaned++;
  }
  stats.cleanedHighlightMeasures = cleaned;

  return { slots, master: slots.map(slot => slot.measure), stats };
}

/**
 * 고유 마디들을 한 줄 perRow개씩 나란히 붙여 줄(Row) 캔버스 데이터로 묶는다.
 * 모든 줄은 같은 높이·같은 가로 기준을 쓰고, 짧은 마지막 줄은 흰 여백으로 채워 폭을 맞춘다.
 */
function buildMeasureRows(master, perRow) {
  const per = Math.max(1, perRow || 4);
  const raw = [];
  let maxW = 0;

  for (let i = 0; i < master.length; i += per) {
    const group = master.slice(i, i + per);
    let w = 0;
    for (const m of group) w += m.width;
    raw.push({ start: i, group, width: w });
    if (w > maxW) maxW = w;
  }

  const rows = [];

  for (const r of raw) {
    const rgba = new Uint8ClampedArray(maxW * MEASURE_CANON_H * 4);
    rgba.fill(255);
    let xOff = 0;

    for (const m of r.group) {
      for (let y = 0; y < MEASURE_CANON_H; y++) {
        const srcOff = y * m.width * 4;
        const dstOff = (y * maxW + xOff) * 4;
        rgba.set(m.rgba.subarray(srcOff, srcOff + m.width * 4), dstOff);
      }
      xOff += m.width;
    }

    rows.push({
      width: maxW,
      height: MEASURE_CANON_H,
      rgba,
      measureIndices: r.group.map((_, k) => r.start + k),
      measureCount: r.group.length
    });
  }

  return rows;
}

/**
 * 큰 RGBA 버퍼를 박스 평균으로 줄여 작업용(폭 workW) 버퍼를 만든다 (분석용).
 */
function resizeRgbaBox(src, sw, sh, dw, dh) {
  const out = new Uint8ClampedArray(dw * dh * 4);
  const xRatio = sw / dw;
  const yRatio = sh / dh;

  for (let y = 0; y < dh; y++) {
    const sy0 = Math.floor(y * yRatio);
    let sy1 = Math.floor((y + 1) * yRatio);
    if (sy1 <= sy0) sy1 = sy0 + 1;
    if (sy1 > sh) sy1 = sh;

    for (let x = 0; x < dw; x++) {
      const sx0 = Math.floor(x * xRatio);
      let sx1 = Math.floor((x + 1) * xRatio);
      if (sx1 <= sx0) sx1 = sx0 + 1;
      if (sx1 > sw) sx1 = sw;

      let r = 0, g = 0, b = 0, a = 0, n = 0;

      for (let yy = sy0; yy < sy1; yy++) {
        const rowOff = yy * sw;
        for (let xx = sx0; xx < sx1; xx++) {
          const p = (rowOff + xx) * 4;
          r += src[p]; g += src[p + 1]; b += src[p + 2]; a += src[p + 3];
          n++;
        }
      }

      const o = (y * dw + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
    }
  }

  return out;
}
/* ===== DETECTION CORE END ===== */

/* =====================================================================
   10. 검출 실행 (캔버스 → DETECTION CORE → 줄 이미지 잘라내기)
   ===================================================================== */

const DETECT_MAX_WIDTH = 1000;
const LINE_MAX_WIDTH = 1800;

function cropLineCanvas(src, rect, workWidth, workHeight) {
  const fx = src.width / workWidth;
  const fy = src.height / workHeight;

  const sx = Math.max(0, Math.floor(rect.x * fx));
  const sy = Math.max(0, Math.floor(rect.y * fy));
  const sw = Math.min(src.width - sx, Math.ceil(rect.w * fx));
  const sh = Math.min(src.height - sy, Math.ceil(rect.h * fy));

  if (sw < 2 || sh < 2) return null;

  const outWidth = Math.max(1, Math.min(LINE_MAX_WIDTH, sw));
  const scale = outWidth / sw;
  const outHeight = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement("canvas");
  canvas.width = outWidth;
  canvas.height = outHeight;

  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, outWidth, outHeight);

  return canvas;
}

function getCanvasURL(canvas) {
  let url = groupCanvasCache.get(canvas);

  if (!url) {
    url = canvas.toDataURL("image/png");
    groupCanvasCache.set(canvas, url);
  }

  return url;
}

async function runDetection() {
  if (stitchedGroups.length === 0) {
    detectedLines = [];
    detectInfo = null;
    updateDetectUI();
    renderPDFPreview();
    return;
  }

  detectBadge.textContent = "검출 중…";
  detectBadge.className = "badge";

  resultMode = "vertical";
  measureResult = null;

  const options = {
    sensitivity: Number(sensitivityInput.value) || 50,
    autoSplit: autoSplitCheckbox.checked
  };

  const lines = [];
  let systemsCount = 0;
  let dropped = 0;
  const failed = [];

  for (let g = 0; g < stitchedGroups.length; g++) {
    const src = stitchedGroups[g];

    const workWidth = Math.max(1, Math.min(DETECT_MAX_WIDTH, src.width));
    const workHeight = Math.max(
      1,
      Math.round(src.height * (workWidth / src.width))
    );

    const work = document.createElement("canvas");
    work.width = workWidth;
    work.height = workHeight;

    const wctx = work.getContext("2d", { willReadFrequently: true });
    if (!wctx) continue;

    wctx.drawImage(src, 0, 0, workWidth, workHeight);

    let imageData;
    try {
      imageData = wctx.getImageData(0, 0, workWidth, workHeight);
    } catch (error) {
      failed.push(`구간 ${g + 1}: 읽기 실패`);
      continue;
    }

    const result = analyzeScorePixels(
      workWidth,
      workHeight,
      imageData.data,
      options
    );

    systemsCount += result.summary.systems;
    dropped += result.summary.dropped;

    if (!result.ok) {
      failed.push(`구간 ${g + 1}: ${result.reason}`);
    }

    for (const rect of result.lines) {
      const canvas = cropLineCanvas(src, rect, workWidth, workHeight);
      if (!canvas) continue;

      lines.push({
        canvas,
        dataURL: null,
        order: lines.length + 1,
        groupIndex: g,
        barCount: rect.barCount,
        totalBars: rect.totalBars,
        sliced: rect.sliced,
        partial: rect.partial,
        confidence: rect.confidence,
        // 원본 폭 대비 이 줄의 폭 비율 (같은 음표 크기를 유지하는 페이지 배치용)
        widthFraction: rect.w / workWidth,
        excluded: false
      });
    }

    // iPad에서 UI가 멈추지 않도록 구간마다 한 프레임 양보
    await wait(0);
  }

  detectedLines = lines;
  let maxFraction = 0;
  for (const line of lines) {
    if (line.widthFraction > maxFraction) maxFraction = line.widthFraction;
  }

  detectInfo = {
    systems: systemsCount,
    dropped,
    failed,
    total: lines.length,
    high: lines.filter(line => line.confidence === "high").length,
    medium: lines.filter(line => line.confidence === "medium").length,
    low: lines.filter(line => line.confidence === "low").length,
    sliced: lines.filter(line => line.sliced).length,
    maxFraction: maxFraction || 1
  };

  updateDetectUI();
  renderPDFPreview();
}

/* =====================================================================
   11. A4 페이지 배치 · 미리보기
   ===================================================================== */

const CONFIDENCE_LABEL = {
  high: "신뢰 높음",
  medium: "신뢰 보통",
  low: "신뢰 낮음"
};

function getLinesPerPage() {
  return Math.max(1, Number(linesPerPageSelect.value) || 4);
}

// 4마디 분할로 짧아진 줄도 모든 줄와 같은 음표 크기로 보이도록
// (가장 넓은 줄을 100%로 두고 줄마다 폭을 비율로 지정)
function getLineWidthPercent(line) {
  const maxFraction = detectInfo && detectInfo.maxFraction > 0
    ? detectInfo.maxFraction
    : 1;
  const fraction = line.widthFraction > 0 ? line.widthFraction : 1;
  return Math.max(5, Math.min(100, (fraction / maxFraction) * 100));
}

function getLayoutMode() {
  const value = layoutModeSelect.value;
  if (value === "strip") return "strip";
  if (value === "measure") return "measure";
  if (value === "vertical" || value === "detect") return "vertical";
  return "auto";
}

// 페이지 미리보기/인쇄를 만들 수 있는 결과가 있는지
function hasSheetResult() {
  return stitchedGroups.length > 0 || (measureResult !== null && detectedLines.length > 0);
}

function resetDetectUI() {
  detectBadge.textContent = "대기";
  detectBadge.className = "badge";
  detectSummary.textContent = "아직 줄 검출을 실행하지 않았습니다.";
  lineList.innerHTML = "";
}

// 가로 마디 연결 결과용 검출 표시 (한 줄 = 4마디 묶음)
function updateMeasureDetectUI() {
  const included = detectedLines.filter(line => !line.excluded);
  const perPage = getLinesPerPage();
  const measuresShown = included.reduce((sum, line) => sum + line.barCount, 0);
  const pageCount = included.length ? Math.ceil(included.length / perPage) : 0;

  detectBadge.textContent = `${measuresShown}마디 · ${included.length}줄 · ${pageCount}페이지`;
  detectBadge.className = "badge ok";

  const st = detectInfo.stats || {};
  const parts = [
    `가로 마디 연결: 캡처 이미지 ${detectInfo.framesAnalyzed}장 중 ${st.framesWithMeasures || 0}장에서 마디 인식 (인식된 마디 총 ${st.totalFrameMeasures || 0}개)`,
    `고유 마디 ${detectInfo.uniqueMeasures}개 (중복 마디 ${st.duplicatesRemoved || 0}개 제거 · 중복 프레임 ${st.duplicateFrames || 0}장 건너뜀)`,
    `같은 화면 반복 ${st.sameScreenMergedFrames || 0}장 합침(마디 ${st.sameScreenMergedMeasures || 0}개) · 스크롤 겹침 마디 ${st.overlapMergedMeasures || 0}개 합침 · 화면 전환 ${st.screenChanges || 0}번 새로 추가`,
    `재생 하이라이트 정리 ${st.cleanedHighlightMeasures || 0}개`,
    `한 줄 4마디 × 한 페이지 ${perPage}줄 → ${pageCount}페이지`
  ];

  // 노이즈 보정 진단: 실제 영상에서 흔들림으로 판정이 흔들린 부분을 따로 알려 준다
  const fixBits = [];
  if (st.fuzzySameScreenFrames) fixBits.push(`노이즈 낀 같은 화면 ${st.fuzzySameScreenFrames}장 보정`);
  if (st.partialMergedMeasures) fixBits.push(`일부만 인식된 같은 화면 ${st.partialFrames || 0}장(마디 ${st.partialMergedMeasures}개) 합침`);
  if (st.fuzzyOverlapFrames) fixBits.push(`노이즈 낀 스크롤 겹침 ${st.fuzzyOverlapFrames}건 보정`);
  if (st.transientFrames) fixBits.push(`화면 전환 중 짧은 프레임 ${st.transientFrames}장 무시`);
  if (st.repeatRestarts) fixBits.push(`재생 반복 시작 ${st.repeatRestarts}번 감지`);
  if (fixBits.length) parts.push(fixBits.join(" · "));

  if (detectInfo.partialSkipped > 0) {
    parts.push(`화면 가장자리서 잘린 마디 조각 ${detectInfo.partialSkipped}개 제외`);
  }

  detectSummary.textContent = parts.join(" · ");

  detectedLines.forEach((line, index) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className =
      `chip conf-${line.confidence}${line.excluded ? " excluded" : ""}`;

    const range = line.measureStart === line.measureEnd
      ? `${line.measureStart}번 마디`
      : `${line.measureStart}–${line.measureEnd}번 마디`;

    chip.textContent = `${index + 1}. ${range} (${line.barCount}마디)`;
    chip.title = "눌러서 이 줄을 결과에서 빼거나 다시 넣기";

    chip.addEventListener("click", () => {
      line.excluded = !line.excluded;
      updateDetectUI();
      renderPDFPreview();
    });

    lineList.append(chip);
  });
}

function updateDetectUI() {
  lineList.innerHTML = "";

  if (detectInfo === null) {
    resetDetectUI();
    return;
  }

  if (detectInfo.mode === "measures" && detectedLines.length > 0) {
    updateMeasureDetectUI();
    return;
  }

  if (detectedLines.length === 0) {
    detectBadge.textContent = "검출 실패";
    detectBadge.className = "badge warn";
    const reason = detectInfo.failed.length
      ? detectInfo.failed.join(" / ")
      : "오선을 찾지 못했습니다.";
    detectSummary.textContent =
      `${reason} → 원본 이어 붙인 이미지 그대로 배치합니다. 민감도를 바꿔 다시 검출해 볼 수 있습니다.`;
    return;
  }

  const included = detectedLines.filter(line => !line.excluded);
  const perPage = getLinesPerPage();
  const pageCount = getLayoutMode() === "strip"
    ? stitchedGroups.length
    : Math.ceil(included.length / perPage);

  detectBadge.textContent = `${included.length}줄 · ${pageCount}페이지`;
  detectBadge.className = "badge ok";

  const parts = [
    `오선 ${detectInfo.systems}개 묶음에서 ${detectInfo.total}줄 검출`,
    `신뢰 높음 ${detectInfo.high} · 보통 ${detectInfo.medium} · 낮음 ${detectInfo.low}`,
    `4마디 분할 ${detectInfo.sliced}줄`,
    `한 페이지 ${perPage}줄 → ${pageCount}페이지`
  ];

  if (detectInfo.dropped > 0) {
    parts.push(`가장자리 잘린 조각 ${detectInfo.dropped}개 제외`);
  }

  if (detectInfo.failed.length) {
    parts.push(`일부 실패: ${detectInfo.failed.join(" / ")}`);
  }

  detectSummary.textContent = parts.join(" · ");

  detectedLines.forEach((line, index) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className =
      `chip conf-${line.confidence}${line.excluded ? " excluded" : ""}`;

    const barText = line.sliced
      ? `${line.barCount}마디 (${line.totalBars}마디 중 분할)`
      : `${line.barCount}마디`;

    const partialText = line.partial ? " · 잘림" : "";

    chip.textContent =
      `${index + 1}. ${barText} · ${CONFIDENCE_LABEL[line.confidence]}${partialText}`;
    chip.title = "눌러서 이 줄을 결과에서 빼거나 다시 넣기";

    chip.addEventListener("click", () => {
      line.excluded = !line.excluded;
      updateDetectUI();
      renderPDFPreview();
    });

    lineList.append(chip);
  });
}

/* --- 최종 A4 렌더 화질 보정: 악보 진하기 (검출·비교에는 사용하지 않음) ---
 * 가로 마디 줄 이미지는 영상에서 잘라 표준 크기로 다시 그린 것이라 가는 오선·마디선·
 * 프렛 숫자 테두리가 회색으로 옅게 남는다. A4 미리보기·인쇄에 넣을 때만 밝기 레벨 커브로
 * 잉크를 진하게 만든다. 검출·마디 분할·중복 제거 결과(픽셀 데이터)는 건드리지 않는다.
 *   v >= white  → 255 (순백 #FFFFFF 유지, 배경 얼룩 없음)
 *   v <= black  → 0
 *   그 사이    → ((v - black) / (white - black)) ^ gamma
 * gamma > 1 일수록 중간 회색(안티앨리어싱)이 어두워져 가는 선이 또렷해진다.
 */
const SHEET_TONE_PRESETS = {
  normal:  { gamma: 1,   white: 230, black: 10 },  // 보정 없음 (원본 그대로)
  bold:    { gamma: 2.9, white: 230, black: 10 },  // 기본: 진하게
  boldest: { gamma: 4.3, white: 230, black: 10 }   // 아주 진하게
};
const SHEET_TONE_DEFAULT = "bold";
const sheetToneCache = new WeakMap();   // 원본 canvas → Map(toneKey → dataURL)

function getSheetTone() {
  const key = toneSelect ? toneSelect.value : SHEET_TONE_DEFAULT;
  return SHEET_TONE_PRESETS[key] ? key : SHEET_TONE_DEFAULT;
}

function buildSheetToneLUT(preset) {
  const lut = new Uint8ClampedArray(256);

  if (!preset || preset.gamma <= 1) {
    for (let v = 0; v < 256; v++) lut[v] = v;
    return lut;
  }

  const range = Math.max(1, preset.white - preset.black);

  for (let v = 0; v < 256; v++) {
    if (v >= preset.white) { lut[v] = 255; continue; }
    const x = (v - preset.black) / range;
    lut[v] = x <= 0 ? 0 : Math.round(255 * Math.pow(x, preset.gamma));
  }

  return lut;
}

// 원본 줄 canvas는 그대로 두고, 잉크 밝기만 밝기 커브로 진하게 만든 새 canvas를 돌려준다.
// 흰 종이가 아닌 색깔 픽셀(재생 하이라이트 등 원본 색)은 건드리지 않는다.
function applySheetTone(sourceCanvas, toneKey) {
  const preset = SHEET_TONE_PRESETS[toneKey];
  if (!preset || preset.gamma <= 1) return sourceCanvas;

  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  if (!w || !h) return sourceCanvas;

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (
    !ctx ||
    typeof ctx.drawImage !== "function" ||
    typeof ctx.getImageData !== "function" ||
    typeof ctx.putImageData !== "function"
  ) {
    return sourceCanvas;
  }

  ctx.drawImage(sourceCanvas, 0, 0);

  let image;
  try {
    image = ctx.getImageData(0, 0, w, h);
  } catch (error) {
    return sourceCanvas;
  }

  const data = image.data;
  const lut = buildSheetToneLUT(preset);

  for (let p = 0; p < data.length; p += 4) {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);

    if (mx - mn > 8) continue;   // 색깔 픽셀은 원본 유지

    const out = lut[mx];
    data[p] = out;
    data[p + 1] = out;
    data[p + 2] = out;
    data[p + 3] = 255;
  }

  ctx.putImageData(image, 0, 0);
  return canvas;
}

// 미리보기·인쇄용 줄 이미지 URL (같은 canvas·같은 진하기는 한 번만 계산)
function getSheetRenderURL(sourceCanvas, toneKey) {
  const preset = SHEET_TONE_PRESETS[toneKey];
  if (!preset || preset.gamma <= 1) return getCanvasURL(sourceCanvas);

  let byTone = sheetToneCache.get(sourceCanvas);
  if (byTone && byTone.has(toneKey)) return byTone.get(toneKey);

  const toned = applySheetTone(sourceCanvas, toneKey);
  const url = toned === sourceCanvas
    ? getCanvasURL(sourceCanvas)
    : toned.toDataURL("image/png");

  if (!byTone) {
    byTone = new Map();
    sheetToneCache.set(sourceCanvas, byTone);
  }
  byTone.set(toneKey, url);

  return url;
}

function buildSheetPage(items, pageIndex, totalPages, title) {
  const sheet = document.createElement("div");
  sheet.className = "pdf-page";
  const tone = getSheetTone();

  const header = document.createElement("div");
  header.className = "sheet-header";

  const titleEl = document.createElement("div");
  titleEl.className = "sheet-title";

  if (pageIndex === 0 && title) titleEl.textContent = title;

  header.append(titleEl);

  const linesWrap = document.createElement("div");
  linesWrap.className = "sheet-lines";

  items.forEach(item => {
    const slot = document.createElement("div");
    slot.className = "sheet-line";

    const img = document.createElement("img");
    img.decoding = "async";

    if (item.type === "strip") {
      img.src = getSheetRenderURL(item.canvas, tone);
      img.alt = `연결된 악보 구간 ${pageIndex + 1}`;
    } else {
      img.src = getSheetRenderURL(item.line.canvas, tone);
      img.alt = `악보 ${item.line.order}번째 줄`;
      // 줄마다 같은 음표 크기를 유지하도록 폭을 비율로 지정 (height:auto 유지)
      img.style.width = `${getLineWidthPercent(item.line).toFixed(2)}%`;
    }

    slot.append(img);
    linesWrap.append(slot);
  });

  const footer = document.createElement("div");
  footer.className = "sheet-footer";

  const pageNum = document.createElement("span");
  pageNum.className = "sheet-page-num";
  pageNum.textContent = `${pageIndex + 1} / ${totalPages}`;

  footer.append(pageNum);

  sheet.append(header, linesWrap, footer);

  return sheet;
}

// A4 PDF 페이지 구성
function renderPDFPreview() {
  pdfPreview.innerHTML = "";

  if (!hasSheetResult()) {
    const p = document.createElement("p");
    p.className = "preview-empty";

    if (selectedImages.length === 0) {
      p.textContent =
        "3단계에서 악보 이미지를 추출하거나 직접 추가한 뒤 '중복 제거 및 악보 연결'을 실행해 주세요.";
    } else if (isStitching || isAnalyzing) {
      p.textContent = "악보 이미지를 분석하고 있습니다…";
    } else {
      p.textContent =
        "'중복 제거 및 악보 연결'을 실행하면 이곳에 A4 페이지 미리보기가 나타납니다.";
    }

    pdfPreview.append(p);
    return;
  }

  const mode = getLayoutMode();
  const perPage = getLinesPerPage();
  const title = scoreTitleInput.value.trim();

  let pageItems = [];
  let emptyReason = "";

  if (mode === "strip") {
    if (stitchedGroups.length > 0) {
      pageItems = stitchedGroups.map(canvas => [{ type: "strip", canvas }]);
    } else {
      emptyReason = "배치 방식을 '원본 이어 붙인 이미지 그대로'로 바꾸려면 '중복 제거 및 악보 연결'을 한 번 더 눌러 주세요.";
    }
  } else {
    const lines = detectedLines.filter(line => !line.excluded);

    if (lines.length === 0) {
      if (detectedLines.length === 0) {
        // 오선 검출 실패 → 원본 이어 붙인 이미지 그대로 자동 대체
        pageItems = stitchedGroups.map(canvas => [{ type: "strip", canvas }]);
        emptyReason = "오선을 찾지 못해 원본 이어 붙인 이미지 그대로 배치했습니다.";
      } else {
        emptyReason = "포함된 줄이 없습니다. 위 검출 결과에서 줄을 다시 눌러 포함해 주세요.";
      }
    } else {
      for (let i = 0; i < lines.length; i += perPage) {
        pageItems.push(
          lines.slice(i, i + perPage).map(line => ({ type: "line", line }))
        );
      }
    }
  }

  if (pageItems.length === 0) {
    const p = document.createElement("p");
    p.className = "preview-empty";
    p.textContent = emptyReason || "표시할 페이지가 없습니다.";
    pdfPreview.append(p);
    return;
  }

  const total = pageItems.length;

  pageItems.forEach((items, pageIndex) => {
    pdfPreview.append(buildSheetPage(items, pageIndex, total, title));
  });

  if (emptyReason) {
    const note = document.createElement("p");
    note.className = "preview-empty";
    note.textContent = emptyReason;
    pdfPreview.append(note);
  }
}

/* =====================================================================
   12. 4단계 컨트롤 이벤트
   ===================================================================== */

scoreTitleInput.addEventListener("input", () => {
  if (hasSheetResult()) renderPDFPreview();
});

linesPerPageSelect.addEventListener("change", () => {
  updateDetectUI();
  renderPDFPreview();
});

// 악보 진하기는 다시 검출하지 않고 미리보기·인쇄 이미지만 다시 만든다
if (toneSelect) {
  toneSelect.addEventListener("change", () => {
    if (hasSheetResult()) renderPDFPreview();
  });
}

layoutModeSelect.addEventListener("change", () => {
  const wanted = getLayoutMode();

  // 지금 결과와 다른 방식으로 바꾼 경우: 다시 분석해야 한다는 안내
  if (resultMode === "measures" && (wanted === "vertical" || wanted === "strip")) {
    stitchStatus.textContent =
      "배치 방식을 바꿨습니다. '중복 제거 및 악보 연결'을 누르면 새 방식으로 다시 분석합니다.";
  } else if (wanted === "measure" && resultMode !== "measures") {
    stitchStatus.textContent =
      "배치 방식을 바꿨습니다. '중복 제거 및 악보 연결'을 누르면 가로 마디 연결로 다시 분석합니다.";
  }

  updateDetectUI();
  renderPDFPreview();
});

sensitivityInput.addEventListener("input", () => {
  sensitivityValue.textContent = sensitivityInput.value;
});

sensitivityInput.addEventListener("change", () => {
  if (isStitching) return;
  if (resultMode === "measures" && measureResult) {
    stitchImages().catch(error => console.error(error));
  } else if (stitchedGroups.length) {
    runDetection().catch(error => console.error(error));
  }
});

autoSplitCheckbox.addEventListener("change", () => {
  if (stitchedGroups.length) {
    runDetection().catch(error => console.error(error));
  }
});

if (cleanHighlightCheckbox) {
  cleanHighlightCheckbox.addEventListener("change", () => {
    if (isStitching) return;
    if (resultMode === "measures" && measureResult) {
      stitchImages().catch(error => console.error(error));
    }
  });
}

// 겹침·반복 판정 강도 / 모든 프레임 그대로 추가 옵션 변경 시 가로 마디 연결을 다시 실행
if (mergeStrictnessSelect) {
  mergeStrictnessSelect.addEventListener("change", () => {
    if (isStitching) return;
    if (resultMode === "measures" && measureResult) {
      stitchImages().catch(error => console.error(error));
    }
  });
}

if (keepAllFramesCheckbox) {
  keepAllFramesCheckbox.addEventListener("change", () => {
    if (isStitching) return;
    if (resultMode === "measures" && measureResult) {
      stitchImages().catch(error => console.error(error));
    }
  });
}

redetectButton.addEventListener("click", () => {
  if (selectedImages.length === 0) {
    alert("먼저 3단계에서 악보 이미지를 추출해 주세요.");
    return;
  }

  const wanted = getLayoutMode();

  // 가로 마디 연결 결과인데 여전히 가로 마디 모드(auto/measure)면 다시 분석
  if (resultMode === "measures" && wanted !== "vertical" && wanted !== "strip") {
    stitchImages();
    return;
  }

  // 세로 악보 결과가 없거나(가로 마디 결과뿐이거나), 아직 아무 결과도 없으면 다시 실행
  if (stitchedGroups.length === 0) {
    stitchImages();
    return;
  }

  runDetection().catch(error => console.error(error));
});

// 완성 단계
document.getElementById("toPage4").addEventListener("click", () => {
  if (selectedImages.length === 0) {
    alert("먼저 악보 이미지를 추출해 주세요.");
    return;
  }

  goToPage(4);
});

// PDF 출력
makePDFButton.addEventListener("click", () => {
  if (!hasSheetResult()) {
    alert("먼저 중복 제거 및 악보 연결을 실행해 주세요.");
    return;
  }

  renderPDFPreview();

  let hasPage = false;
  for (const child of pdfPreview.children) {
    if (child.className === "pdf-page") { hasPage = true; break; }
  }

  if (!hasPage) {
    alert("표시할 페이지가 없습니다. '중복 제거 및 악보 연결'을 다시 실행해 주세요.");
    return;
  }

  const title = scoreTitleInput.value.trim();
  if (title) document.title = title;

  window.print();
});

window.addEventListener("afterprint", () => {
  document.title = baseDocumentTitle;
});

/* =====================================================================
   13. 초기 화면
   ===================================================================== */

sensitivityValue.textContent = sensitivityInput.value;
updateSelectionBox();
goToPage(1);

console.info("Score Extractor v2026.12.31 · Created by Dongyoon Kim");
