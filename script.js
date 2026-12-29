"use strict";
/* Score Extractor — Created by Dongyoon Kim (2026) | https://github.com/dongyoon132/score-extractor */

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
 * 자동 캡처 판정 상태 기계 (순수 함수 — DOM·비디오 접근 없음, 단위 테스트 가능).
 *
 * 프레임마다 잉크 밝기 프로필 차이를 받아서 '지금 장면을 저장할지' 결정한다.
 *  1) 화면이 멈추면 stableRequired 동안 조용해진 뒤 한 번 저장한다.
 *  2) 페이지가 통째로 바뀐 큰 변화(bigChangeThreshold)는 기다리지 않고 바로 저장한다.
 *  3) 스크롤처럼 계속 변하는 동안에도 motionSaveInterval 마다 중간 장면을 저장해
 *     '잠깐 지나가는 마디'를 통째로 건너뛰지 않는다.
 *  4) 아주 천천히 밀리는 화면도 마지막 저장본과의 누적 차이(driftThreshold)로 감지한다.
 */
function createCaptureSampler(options) {
  const opts = Object.assign({
    changeThreshold: 4.0,
    driftThreshold: 6.0,
    bigChangeThreshold: 14.0,
    stableRequired: 0.35,
    minSaveInterval: 0.3,
    motionSaveInterval: 0.7,
    minSaveDifference: 2.0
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

  function push(time, profile) {
    if (!prevProfile) {
      prevProfile = profile;
      lastChangeTime = time;
      pending = true;
      return { save: false, reason: "first" };
    }

    const d = compareFrames(prevProfile, profile);
    const drift = compareFrames(lastSavedProfile, profile);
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
      minSaveDifference: 2.0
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

        if (clock - lastSampleAt >= 40) {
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

    frames.push({
      index: i,
      srcW,
      srcH,
      workWidth,
      workHeight,
      aspect: srcW / Math.max(1, srcH),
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
    { duplicateThreshold: MEASURE_DUPLICATE_THRESHOLD, keepAll },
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
const MEASURE_FINE_H = 72;
const MEASURE_FINE_BLOCK = 4;
const MEASURE_DUPLICATE_THRESHOLD = 0.85;
const MEASURE_BLANK_ENERGY = 0.35;

// 마디 동일 판정: 상관도만 보지 않고 잉크 픽셀 차이·국소 구조 일치를 함께 본다.
// 숫자 하나(2↔3 등)만 다른 마디는 국소 차이 집중도(ratio)에서 걸러진다.
// 임계값은 실제 캡처(축소·JPEG·미세 흔들림)로 인한 같은 마디 간 잡음(합성 21프레임 실측:
// NCC≥0.89, L1≤0.19, ratio≤18)을 통과시키고, 다른 마디(NCC≤0.80, L1≥0.21)는 막도록 잡았다.
const MEASURE_MATCH_DEFAULTS = {
  nccThreshold: 0.85,
  l1Max: 0.20,
  maxBlockMax: 0.90,
  ratioMax: 22,
  widthTolerance: 0.025,
  widthToleranceMin: 5,
  blankEnergy: 0.35,
  blankL1Max: 0.05,
  blankBlockMax: 0.20
};

// 사용자가 고를 수 있는 판정 강도 (기본: 표준 · 반복 마디 보존)
const MEASURE_MATCH_PRESETS = {
  safe: { nccThreshold: 0.85, l1Max: 0.20, maxBlockMax: 0.90, ratioMax: 22 },
  strict: { nccThreshold: 0.90, l1Max: 0.14, maxBlockMax: 0.75, ratioMax: 12 },
  loose: { nccThreshold: 0.80, l1Max: 0.24, maxBlockMax: 0.95, ratioMax: 30 }
};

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

    for (let x = 0; x < width; x++) {
      if (ignoreCol[x]) continue;
      let c = 0;
      let st = 0;
      for (const range of rowRanges) {
        for (let yy = range[0]; yy <= range[1]; yy++) {
          c += bin[yy * width + x];
          st += dark[yy * width + x];
        }
      }
      coverage[x] = c / spanRows;
      strength[x] = st / spanRows;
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

    // 1) 잉크가 진하고 세로로 꽉 찬 '핵심 기둥' 열
    const coreRuns = [];
    let cx = 0;

    while (cx < width) {
      if (!(coverage[cx] >= covTh && strength[cx] >= barMinStrength)) { cx++; continue; }

      let x1 = cx;
      while (x1 < width && coverage[x1] >= covTh && strength[x1] >= barMinStrength) x1++;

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

    for (const cut of cuts) boundaries.push({ x: cut.coreRight + 1, closed: true });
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
    cursorCount: cursorCols.length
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

/**
 * 고해상도 잉크 격자(224×72)를 작은 블록(4×4)으로 나눠 국소 차이를 비교한다.
 * - maxBlock: 가장 많이 다른 블록의 상대 차이 (숫자 하나가 다르면 그 블록만 크게 튄다)
 * - meanBlock/ratio: 전체 평균 대비 튀는 정도. 프레임 잡음은 넓게 퍼지고,
 *   진짜 다른 내용은 한곳에 집중되므로 ratio가 커진다.
 * - l1: 전체 잉크 차이 비율
 * 재생 커서를 지운 열(cursorCols)은 비교에서 뺐다.
 */
function measureBlockStats(canonA, canonB, dx, dy) {
  const fa = canonA.signature.fine;
  const fb = canonB.signature.fine;
  const fw = MEASURE_FINE_W;
  const fh = MEASURE_FINE_H;
  const block = MEASURE_FINE_BLOCK;
  const maskA = Array.isArray(canonA.cursorCols) ? canonA.cursorCols : [];
  const maskB = Array.isArray(canonB.cursorCols) ? canonB.cursorCols : [];
  const scaleA = (canonA.width || fw) / fw;
  const scaleB = (canonB.width || fw) / fw;

  const masked = (mask, col, scale) => {
    for (let i = 0; i < mask.length; i++) {
      if (col >= (mask[i][0] - 3) / scale && col <= (mask[i][1] + 3) / scale) return true;
    }
    return false;
  };

  let maxBlock = 0;
  let sumD = 0;
  let blocks = 0;
  let sumAbs = 0;
  let sumMax = 0;

  for (let by = 0; by < fh; by += block) {
    for (let bx = 0; bx < fw; bx += block) {
      let sa = 0;
      let sm = 0;
      let n = 0;

      for (let y = by; y < by + block && y < fh; y++) {
        const yy = y + dy;
        if (yy < 0 || yy >= fh) continue;

        for (let x = bx; x < bx + block && x < fw; x++) {
          const xx = x + dx;
          if (xx < 0 || xx >= fw) continue;
          if (masked(maskA, x, scaleA) || masked(maskB, xx, scaleB)) continue;

          const va = fa[y * fw + x] / 255;
          const vb = fb[yy * fw + xx] / 255;
          sa += Math.abs(va - vb);
          sm += Math.max(va, vb);
          n++;
        }
      }

      if (!n) continue;
      sumAbs += sa;
      sumMax += sm;

      if (sm < 0.25) continue;

      const d = sa / sm;
      blocks++;
      sumD += d;
      if (d > maxBlock) maxBlock = d;
    }
  }

  const mean = blocks > 0 ? sumD / blocks : 0;

  return {
    maxBlock,
    mean,
    ratio: maxBlock / Math.max(0.004, mean),
    l1: sumMax > 0 ? sumAbs / sumMax : 0,
    blocks
  };
}

/**
 * 두 마디가 '같은 마디'인지 엄격하게 판정한다.
 * 상관도(NCC) + 잉크 픽셀 차이(L1) + 국소 구조 차이(maxBlock·ratio) + 폭 일치를 모두 본다.
 * → 비슷하지만 프렛 숫자 하나만 다른 마디를 같은 마디로 착각하지 않는다.
 */
function measuresMatch(canonA, canonB, options) {
  const fail = reason => ({ ok: false, reason, ncc: 0, l1: 1, maxBlock: 1, ratio: 99 });

  if (!canonA || !canonB || !canonA.signature || !canonB.signature) {
    return fail("no-signature");
  }

  const sa = canonA.signature;
  const sb = canonB.signature;

  if (!sa.fine || !sb.fine || sa.fine.length !== MEASURE_FINE_W * MEASURE_FINE_H || sb.fine.length !== MEASURE_FINE_W * MEASURE_FINE_H) {
    return fail("no-fine");
  }

  const opts = Object.assign({}, MEASURE_MATCH_DEFAULTS, options || {});
  const wA = canonA.width || 0;
  const wB = canonB.width || 0;
  const wTol = Math.max(opts.widthToleranceMin, Math.max(wA, wB) * opts.widthTolerance);

  if (Math.abs(wA - wB) > wTol) return fail("width");

  const blankA = sa.energy < opts.blankEnergy;
  const blankB = sb.energy < opts.blankEnergy;

  if (blankA !== blankB) return fail("blank-mismatch");

  const shift = measureBestShift(sa, sb);
  if (!shift) return fail("no-shift");

  let best = null;

  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const st = measureBlockStats(canonA, canonB, shift.dx * 2 + ox, shift.dy * 2 + oy);
      const score = st.maxBlock + st.l1 * 0.5;
      if (!best || score < best.score) best = Object.assign({ score }, st);
    }
  }

  if (blankA && blankB) {
    // 둘 다 거의 빈 마디: 상관도가 불안정하므로 실제 픽셀 차이만으로 비교
    const ok = best.l1 <= opts.blankL1Max && best.maxBlock <= opts.blankBlockMax;
    return Object.assign({ ok, reason: ok ? "match-blank" : "blank-diff", ncc: shift.ncc }, best);
  }

  if (shift.ncc < opts.nccThreshold) {
    return Object.assign(fail("ncc"), { ncc: shift.ncc });
  }

  const ok =
    best.l1 <= opts.l1Max &&
    best.maxBlock <= opts.maxBlockMax &&
    best.ratio <= opts.ratioMax;

  return Object.assign({ ok, reason: ok ? "match" : "local-diff", ncc: shift.ncc }, best);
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
 *  1) 같은 화면(직전 프레임과 마디 1:1 일치, 하이라이트만 이동): 새로 추가하지 않고
 *     하이라이트·커서가 가장 적은 깨끗한 사본으로 제자리 교체(in-place upgrade)만 한다.
 *     단, 재생 위치가 뒤로 되돌아간 경우(1절→2절 반복 등)는 새로운 반복 구간으로 보고 전부 추가한다.
 *  2) 스크롤 겹침: 직전 프레임 tail과 현재 프레임 head가 겹치는 최장 k개 마디만 합치고
 *     나머지는 순서대로 추가한다.
 *  3) 화면 전환(페이지 넘김 등): 겹침이 없으면 반복 마디가 포함돼 있어도 현재 프레임의
 *     모든 마디를 순서대로 추가한다.
 */
function assembleMeasureSequence(frameLists, options) {
  const opts = Object.assign({
    duplicateThreshold: MEASURE_DUPLICATE_THRESHOLD,
    nccThreshold: MEASURE_MATCH_DEFAULTS.nccThreshold,
    l1Max: MEASURE_MATCH_DEFAULTS.l1Max,
    maxBlockMax: MEASURE_MATCH_DEFAULTS.maxBlockMax,
    ratioMax: MEASURE_MATCH_DEFAULTS.ratioMax,
    mergeSameScreen: true,
    mergeOverlap: true,
    preserveRepeats: true,
    keepAll: false
  }, options || {});

  const matchOpts = {
    nccThreshold: opts.nccThreshold,
    l1Max: opts.l1Max,
    maxBlockMax: opts.maxBlockMax,
    ratioMax: opts.ratioMax
  };

  const slots = [];
  let prevList = null;
  let prevSlotRefs = null;
  let prevHighlight = -1;

  const stats = {
    frames: frameLists.length,
    framesWithMeasures: 0,
    emptyFrames: 0,
    duplicateFrames: 0,
    duplicatesRemoved: 0,
    sameScreenMergedFrames: 0,
    sameScreenMergedMeasures: 0,
    overlapMergedFrames: 0,
    overlapMergedMeasures: 0,
    screenChanges: 0,
    newMeasuresAdded: 0,
    totalFrameMeasures: 0,
    cleanerCopiesUsed: 0,
    uniqueMeasures: 0,
    cleanedHighlightMeasures: 0
  };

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

  for (const rawList of frameLists) {
    const list = Array.isArray(rawList) ? rawList : [];

    if (list.length === 0) {
      stats.emptyFrames++;
      continue;
    }

    stats.framesWithMeasures++;
    stats.totalFrameMeasures += list.length;

    if (opts.keepAll || slots.length === 0 || !prevList) {
      const refs = appendAll(list);
      stats.screenChanges++;
      prevList = list;
      prevSlotRefs = refs;
      prevHighlight = measureHighlightIndex(list);
      continue;
    }

    const curHighlight = measureHighlightIndex(list);

    // 1) 직전 프레임과 마디 구성이 1:1로 같은가? (하이라이트/커서만 이동한 같은 화면)
    let allSame = false;

    if (opts.mergeSameScreen && list.length === prevList.length) {
      allSame = true;
      for (let i = 0; i < list.length; i++) {
        if (!measuresMatch(prevList[i], list[i], matchOpts).ok) {
          allSame = false;
          break;
        }
      }
    }

    if (allSame) {
      const restarted =
        opts.preserveRepeats &&
        prevHighlight >= 0 &&
        curHighlight >= 0 &&
        curHighlight < prevHighlight;

      if (restarted) {
        // 같은 마디 구성이지만 재생 위치가 처음으로 되돌아감(1절→2절 반복 등)
        // → 같은 화면의 반복 캡처가 아니라 새 반복 구간으로 보고 모든 마디를 추가한다.
        const refs = appendAll(list);
        stats.screenChanges++;
        prevList = list;
        prevSlotRefs = refs;
        prevHighlight = curHighlight;
        continue;
      }

      for (let i = 0; i < list.length; i++) {
        upgradeSlot(prevSlotRefs[i], list[i]);
        stats.duplicatesRemoved++;
        stats.sameScreenMergedMeasures++;
      }

      stats.duplicateFrames++;
      stats.sameScreenMergedFrames++;
      prevList = list;
      if (curHighlight >= 0) prevHighlight = curHighlight;
      continue;
    }

    // 2) 스크롤 겹침: 직전 프레임 tail과 현재 프레임 head의 최장 일치 k
    let bestK = 0;

    if (opts.mergeOverlap) {
      const maxK = Math.min(prevList.length, list.length);

      for (let k = maxK; k >= 1; k--) {
        let ok = true;

        for (let i = 0; i < k; i++) {
          if (!measuresMatch(prevList[prevList.length - k + i], list[i], matchOpts).ok) {
            ok = false;
            break;
          }
        }

        if (ok) { bestK = k; break; }
      }
    }

    if (bestK >= 1) {
      const refs = [];

      for (let i = 0; i < bestK; i++) {
        const slot = prevSlotRefs[prevList.length - bestK + i];
        upgradeSlot(slot, list[i]);
        stats.duplicatesRemoved++;
        stats.overlapMergedMeasures++;
        refs.push(slot);
      }

      if (bestK < list.length) {
        stats.overlapMergedFrames++;
        for (let i = bestK; i < list.length; i++) {
          const slot = { measure: list[i] };
          slots.push(slot);
          refs.push(slot);
          stats.newMeasuresAdded++;
        }
      } else {
        // 현재 프레임 전체가 직전 프레임 안에 이미 들어 있음(스크롤 되돌림 등)
        stats.duplicateFrames++;
      }

      prevList = list;
      prevSlotRefs = refs;
      if (curHighlight >= 0) prevHighlight = curHighlight;
      continue;
    }

    // 3) 화면이 통째로 바뀜(페이지 넘김 등): 반복 마디가 있어도 전부 순서대로 추가
    {
      const refs = appendAll(list);
      stats.screenChanges++;
      prevList = list;
      prevSlotRefs = refs;
      prevHighlight = curHighlight;
      continue;
    }
  }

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

function buildSheetPage(items, pageIndex, totalPages, title) {
  const sheet = document.createElement("div");
  sheet.className = "pdf-page";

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
      img.src = getCanvasURL(item.canvas);
      img.alt = `연결된 악보 구간 ${pageIndex + 1}`;
    } else {
      if (!item.line.dataURL) {
        item.line.dataURL = getCanvasURL(item.line.canvas);
      }
      img.src = item.line.dataURL;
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

console.info("Score Extractor · Created by Dongyoon Kim");
