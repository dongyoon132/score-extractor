"use strict";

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

// 분석용 축소 이미지 (32×32 흑백 밝기 배열)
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
  const gray = new Float32Array(32 * 32);

  for (let i = 0, g = 0; i < pixels.length; i += 4, g++) {
    gray[g] =
      pixels[i] * 0.299 +
      pixels[i + 1] * 0.587 +
      pixels[i + 2] * 0.114;
  }

  return gray;
}

function compareFrames(a, b) {
  if (!a || !b) return 100;

  let total = 0;

  for (let i = 0; i < a.length; i++) {
    total += Math.abs(a[i] - b[i]);
  }

  return total / a.length;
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

  try {
    video.pause();

    await moveToStart(start);

    video.muted = true;

    await video.play();

    let previousData = null;
    let lastSavedData = null;
    let lastSavedTime = -999;
    let lastChangeTime = video.currentTime;

    let hasPendingChange = true;

    const sampleInterval = 250;
    const changeThreshold = 9;
    const stableRequired = 1.0;

    // 태블릿 화면 잠금 등으로 재생이 멈춘 채 무한 대기하는 것을 방지
    let lastSeenTime = video.currentTime;
    let lastAdvanceAt = Date.now();

    while (
      !stopRequested &&
      video.currentTime < end &&
      !video.ended
    ) {
      await wait(sampleInterval);

      if (video.currentTime !== lastSeenTime) {
        lastSeenTime = video.currentTime;
        lastAdvanceAt = Date.now();
      } else if (Date.now() - lastAdvanceAt > 8000 && (video.paused || video.ended)) {
        throw new Error("영상 재생이 멈춰 분석을 종료했습니다. 화면을 켠 상태로 다시 시도해 주세요.");
      }

      if (
        video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
        video.seeking
      ) {
        continue;
      }

      const currentTime = video.currentTime;
      const canvas = captureFrame();

      if (!canvas) continue;

      const currentData = getAnalysisData(canvas);
      if (!currentData) continue;

      if (previousData === null) {
        lastChangeTime = currentTime;
        hasPendingChange = true;
      } else {
        const difference = compareFrames(
          previousData,
          currentData
        );

        if (difference >= changeThreshold) {
          lastChangeTime = currentTime;
          hasPendingChange = true;
        }
      }

      if (
        hasPendingChange &&
        currentTime - lastChangeTime >= stableRequired
      ) {
        const finalCanvas = captureFrame();

        if (finalCanvas) {
          const finalData = getAnalysisData(finalCanvas);

          const differenceFromSaved = lastSavedData
            ? compareFrames(lastSavedData, finalData)
            : 100;

          if (
            differenceFromSaved >= 3 &&
            currentTime - lastSavedTime >= 0.8
          ) {
            addImage(
              finalCanvas.toDataURL("image/jpeg", 0.95),
              `${currentTime.toFixed(1)}초`
            );

            lastSavedData = finalData;
            lastSavedTime = currentTime;
          }
        }

        hasPendingChange = false;
      }

      previousData = currentData;

      const progress =
        ((currentTime - start) / (end - start)) * 100;

      updateProgress(
        progress,
        "영상 분석 중",
        `${currentTime.toFixed(1)}초 / ${end.toFixed(1)}초 · 추출 ${selectedImages.length}장`
      );
    }

    if (!stopRequested) {
      const finalCanvas = captureFrame();

      if (finalCanvas) {
        const finalData = getAnalysisData(finalCanvas);

        const difference = lastSavedData
          ? compareFrames(lastSavedData, finalData)
          : 100;

        if (difference >= 3) {
          addImage(
            finalCanvas.toDataURL("image/jpeg", 0.95),
            `${video.currentTime.toFixed(1)}초`
          );
        }
      }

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
    needsStitch = false;
    groupCanvasCache = new WeakMap();

    // 오선(줄) 자동 검출까지 이어서 실행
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

const DETECT_DEFAULTS = { sensitivity: 50, autoSplit: true };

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

function detectOtsu(rgba, width, height) {
  const hist = new Uint32Array(256);
  const totalPixels = width * height;
  const step = Math.max(1, Math.floor(totalPixels / 250000));

  let sum = 0;
  let count = 0;

  for (let i = 0; i < totalPixels; i += step) {
    const lum = detectLuminance(rgba, i * 4);
    hist[lum]++;
    sum += lum;
    count++;
  }

  let sumB = 0;
  let wB = 0;
  let bestVar = -1;
  let threshold = 128;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;

    const wF = count - wB;
    if (wF === 0) break;

    sumB += t * hist[t];

    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const diff = mB - mF;
    const variance = wB * wF * diff * diff;

    if (variance > bestVar) {
      bestVar = variance;
      threshold = t;
    }
  }

  return {
    threshold,
    mean: count ? sum / count : 128
  };
}

/**
 * 악보 픽셀에서 오선(줄)과 마디선을 검출한다.
 *
 * @param {number} width  이미지 폭(px)
 * @param {number} height 이미지 높이(px)
 * @param {Uint8ClampedArray} rgba  width*height*4 RGBA 픽셀 데이터
 * @param {{sensitivity?: number, autoSplit?: boolean}} [options]
 * @returns {{
 *   ok: boolean, reason: string,
 *   lines: Array<{x:number,y:number,w:number,h:number,barCount:number,totalBars:number,sliced:boolean,partial:boolean,confidence:string,systemIndex:number,chunkIndex:number}>,
 *   systems: Array<{index:number,top:number,bottom:number,groups:number,barCount:number,confidence:string,sliced:boolean,chunks:number}>,
 *   summary: {systems:number,lines:number,dropped:number,high:number,medium:number,low:number,sliced:number}
 * }}
 */
function analyzeScorePixels(width, height, rgba, options) {
  const opts = Object.assign({}, DETECT_DEFAULTS, options || {});

  const result = {
    ok: false,
    reason: "",
    lines: [],
    systems: [],
    summary: {
      systems: 0,
      lines: 0,
      dropped: 0,
      high: 0,
      medium: 0,
      low: 0,
      sliced: 0
    }
  };

  if (!width || !height || !rgba || width < 80 || height < 40) {
    result.reason = "이미지가 너무 작아 줄을 검출할 수 없습니다.";
    return result;
  }

  // ---- 1) 이진화 + 행별 가장 긴 연속 어두운 구간 ----
  const otsu = detectOtsu(rgba, width, height);
  const inverted = otsu.mean < 110;
  const darkCut = detectClamp(
    Math.round(otsu.threshold + (opts.sensitivity - 50) * 0.8),
    45,
    230
  );

  const total = width * height;
  const bin = new Uint8Array(total);
  const rowRun = new Float32Array(height);
  const rowDark = new Float32Array(height);

  for (let y = 0; y < height; y++) {
    const off = y * width;
    let run = 0;
    let longest = 0;
    let dark = 0;

    for (let x = 0; x < width; x++) {
      const lum = detectLuminance(rgba, (off + x) * 4);
      const isDark = inverted ? lum >= darkCut : lum <= darkCut;

      if (isDark) {
        bin[off + x] = 1;
        dark++;
        run++;
        if (run > longest) longest = run;
      } else {
        run = 0;
      }
    }

    rowRun[y] = longest / width;
    rowDark[y] = dark / width;
  }

  // ---- 2) 오선 후보 행: 가로로 길게 이어진 직선 ----
  const RUN_MIN = 0.28;
  const MAX_LINE_THICK = Math.max(3, Math.round(width * 0.01));
  const staffLines = [];

  let y = 0;
  while (y < height) {
    if (rowRun[y] < RUN_MIN) {
      y++;
      continue;
    }

    let y1 = y;
    let weighted = 0;
    let weightSum = 0;

    while (y1 < height && rowRun[y1] >= RUN_MIN) {
      weighted += y1 * rowDark[y1];
      weightSum += rowDark[y1];
      y1++;
    }

    const thick = y1 - y;

    if (thick <= MAX_LINE_THICK && weightSum > 0) {
      staffLines.push({
        y: weighted / weightSum,
        top: y,
        bottom: y1 - 1,
        thick
      });
    }

    y = y1;
  }

  if (staffLines.length < 5) {
    result.reason = "오선(가로줄)을 찾지 못했습니다.";
    return result;
  }

  // ---- 3) 오선 간격 s 추정 ----
  const gaps = [];
  for (let i = 1; i < staffLines.length; i++) {
    gaps.push(staffLines[i].y - staffLines[i - 1].y);
  }

  let s = detectMedian(gaps.filter(g => g >= 1));
  const nearGaps = gaps.filter(g => g >= s * 0.45 && g <= s * 1.8);
  if (nearGaps.length >= 3) s = detectMedian(nearGaps);

  if (!(s >= 2)) {
    result.reason = "오선 줄 간격을 판별하지 못했습니다.";
    return result;
  }

  // ---- 4) 오선 그룹 → 한 줄(시스템)로 묶기 ----
  const staffGroups = [];
  let currentStaff = null;

  for (let i = 0; i < staffLines.length; i++) {
    const line = staffLines[i];

    if (
      !currentStaff ||
      line.y - currentStaff.lines[currentStaff.lines.length - 1].y > s * 1.7
    ) {
      currentStaff = { lines: [], top: line.y, bottom: line.y };
      staffGroups.push(currentStaff);
    }

    currentStaff.lines.push(line);
    currentStaff.bottom = line.y;
  }

  const systems = [];

  for (let i = 0; i < staffGroups.length; i++) {
    const group = staffGroups[i];
    const prev = systems[systems.length - 1];

    // 그랜드 스태프(두 오선 사이 간격 ≈ 4s)까지 한 줄로 유지
    if (prev && group.top - prev.bottom <= s * 4.8) {
      prev.groups.push(group);
      prev.bottom = group.bottom;
    } else {
      systems.push({ groups: [group], top: group.top, bottom: group.bottom });
    }
  }

  // ---- 5) 시스템별 마디선 검출 및 4마디 분할 ----
  const covTh = detectClamp(0.92 - (opts.sensitivity - 50) * 0.002, 0.82, 0.97);
  const overshootLimit = 1.2 * s;
  const maxBarThick = Math.max(4, Math.round(s * 1.3));

  const lines = [];

  for (let si = 0; si < systems.length; si++) {
    const sys = systems[si];
    const sysTop = sys.top;
    const sysBottom = sys.bottom;

    // 오선 줄이 4개 미만인 묶음 = 잘렸거나 불완전한 줄
    const partial = sys.groups.some(g => g.lines.length < 4);

    // 가장자리에서 잘린 작은 조각은 결과에서 제외
    if (
      partial &&
      sys.groups.every(g => g.lines.length < 3) &&
      (sysTop < s * 2 || sysBottom > height - 1 - s * 2)
    ) {
      result.summary.dropped++;
      continue;
    }

    // 내용(오선 가로줄)의 좌우 범위
    const bandY0 = Math.max(0, Math.round(sysTop - s * 0.5));
    const bandY1 = Math.min(height - 1, Math.round(sysBottom + s * 0.5));
    const bandRows = bandY1 - bandY0 + 1;
    const colInkMin = Math.max(2, Math.round(bandRows * 0.06));

    let contentLeft = -1;
    let contentRight = -1;

    for (let x = 0; x < width; x++) {
      let c = 0;
      for (let yy = bandY0; yy <= bandY1; yy++) c += bin[yy * width + x];
      if (c >= colInkMin) { contentLeft = x; break; }
    }

    for (let x = width - 1; x >= 0; x--) {
      let c = 0;
      for (let yy = bandY0; yy <= bandY1; yy++) c += bin[yy * width + x];
      if (c >= colInkMin) { contentRight = x; break; }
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

    // 각 오선 그룹의 [첫 줄 ~ 마지막 줄] 행 범위만 사용해 열별 세로 커버리지 계산
    const rowRanges = sys.groups.map(g => [
      Math.max(0, Math.round(g.top)),
      Math.min(height - 1, Math.round(g.bottom))
    ]);

    let spanRows = 0;
    for (const range of rowRanges) spanRows += range[1] - range[0] + 1;

    const coverage = new Float32Array(width);

    for (let x = 0; x < width; x++) {
      let dark = 0;
      for (const range of rowRanges) {
        for (let yy = range[0]; yy <= range[1]; yy++) {
          dark += bin[yy * width + x];
        }
      }
      coverage[x] = dark / spanRows;
    }

    const spT = Math.max(0, Math.round(sysTop));
    const spB = Math.min(height - 1, Math.round(sysBottom));

    const rawBars = [];
    let x = 0;

    while (x < width) {
      if (coverage[x] < covTh) {
        x++;
        continue;
      }

      let x1 = x;
      let strength = 0;

      while (x1 < width && coverage[x1] >= covTh) {
        if (coverage[x1] > strength) strength = coverage[x1];
        x1++;
      }

      const thick = x1 - x;

      if (thick <= maxBarThick) {
        const centerCol = Math.floor((x + x1 - 1) / 2);

        let up = 0;
        for (
          let yy = spT - 1;
          yy >= 0 && bin[yy * width + centerCol];
          yy--
        ) up++;

        let down = 0;
        for (
          let yy = spB + 1;
          yy < height && bin[yy * width + centerCol];
          yy++
        ) down++;

        // 마디선은 오선 위/아래로 거의 튀어나오지 않는다.
        // 위/아래로 길게 튀어나오면 음표 기둥(스템) 등으로 간주하고 제외
        if (up < overshootLimit && down < overshootLimit) {
          rawBars.push({
            left: x,
            right: x1 - 1,
            center: (x + x1 - 1) / 2,
            strength
          });
        }
      }

      x = x1;
    }

    // 내부 마디선만 남기고(음자리표·조표·박자표 영역, 오른쪽 종지선 제외) 가까운 후보 병합
    const minBarGap = contentW * 0.05;
    const interior = [];

    for (const bar of rawBars) {
      if (bar.center < contentLeft + contentW * 0.06) continue;
      if (bar.center > contentRight - contentW * 0.02) continue;

      const last = interior[interior.length - 1];

      if (last && bar.center - last.center < minBarGap) {
        if (bar.strength > last.strength) {
          interior[interior.length - 1] = bar;
        }
      } else {
        interior.push(bar);
      }
    }

    const barCount = interior.length + 1;

    let minStrength = 1;
    for (const bar of interior) {
      if (bar.strength < minStrength) minStrength = bar.strength;
    }

    const boundaries = [contentLeft];
    for (const bar of interior) boundaries.push(bar.center);
    boundaries.push(contentRight);

    let minWidth = contentW;
    for (let i = 1; i < boundaries.length; i++) {
      const w = boundaries[i] - boundaries[i - 1];
      if (w < minWidth) minWidth = w;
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

    const chunkBounds = [contentLeft];

    if (canSlice) {
      // 4마디마다(= 4번째 내부 마디선) 자른다
      for (let k = 3; k < interior.length; k += 4) {
        chunkBounds.push(interior[k].right + 1);
      }
    }

    chunkBounds.push(contentRight + 1);

    // 위아래 크롭 범위: 이웃한 줄과 겹치지 않도록 중간 지점에서 제한
    const limitTop = si > 0
      ? (systems[si - 1].bottom + sysTop) / 2
      : 0;
    const limitBottom = si < systems.length - 1
      ? (sysBottom + systems[si + 1].top) / 2
      : height - 1;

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
      barCount,
      confidence,
      sliced: canSlice,
      chunks: chunkTotal
    });

    const padX = Math.round(width * 0.008);

    for (let ci = 0; ci < chunkTotal; ci++) {
      const x0 = chunkBounds[ci] - (ci === 0 ? padX : 0);
      const x1 = chunkBounds[ci + 1] + (ci === chunkTotal - 1 ? padX : 0);

      const cx = Math.max(0, Math.floor(x0));
      const cw = Math.min(width - cx, Math.ceil(x1) - cx);

      if (cw < 10) continue;

      const barsInChunk = canSlice
        ? Math.min(4, barCount - ci * 4)
        : barCount;

      lines.push({
        x: cx,
        y: cropTop,
        w: cw,
        h: cropH,
        systemIndex: si + 1,
        chunkIndex: ci + 1,
        barCount: barsInChunk,
        totalBars: barCount,
        sliced: canSlice,
        partial,
        confidence
      });

      result.summary[confidence]++;
      if (canSlice) result.summary.sliced++;
    }
  }

  result.lines = lines;
  result.summary.systems = result.systems.length;
  result.summary.lines = lines.length;
  result.ok = lines.length > 0;

  if (!result.ok) {
    result.reason = "오선은 찾았지만 사용할 수 있는 줄을 만들지 못했습니다.";
  }

  return result;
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
  return layoutModeSelect.value === "strip" ? "strip" : "detect";
}

function resetDetectUI() {
  detectBadge.textContent = "대기";
  detectBadge.className = "badge";
  detectSummary.textContent = "아직 줄 검출을 실행하지 않았습니다.";
  lineList.innerHTML = "";
}

function updateDetectUI() {
  lineList.innerHTML = "";

  if (detectInfo === null) {
    resetDetectUI();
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

  if (stitchedGroups.length === 0) {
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
    pageItems = stitchedGroups.map(canvas => [{ type: "strip", canvas }]);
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
  if (stitchedGroups.length) renderPDFPreview();
});

linesPerPageSelect.addEventListener("change", () => {
  updateDetectUI();
  renderPDFPreview();
});

layoutModeSelect.addEventListener("change", () => {
  updateDetectUI();
  renderPDFPreview();
});

sensitivityInput.addEventListener("input", () => {
  sensitivityValue.textContent = sensitivityInput.value;
});

sensitivityInput.addEventListener("change", () => {
  if (stitchedGroups.length) {
    runDetection().catch(error => console.error(error));
  }
});

autoSplitCheckbox.addEventListener("change", () => {
  if (stitchedGroups.length) {
    runDetection().catch(error => console.error(error));
  }
});

redetectButton.addEventListener("click", () => {
  if (stitchedGroups.length === 0) {
    if (selectedImages.length === 0) {
      alert("먼저 3단계에서 악보 이미지를 추출해 주세요.");
      return;
    }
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
  if (stitchedGroups.length === 0) {
    alert("먼저 중복 제거 및 악보 연결을 실행해 주세요.");
    return;
  }

  renderPDFPreview();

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
