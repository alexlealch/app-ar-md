// Registrar componente de rotación táctil antes de que cargue el DOM
AFRAME.registerComponent('touch-rotator', {
  schema: { 
    speed: { default: 0.5 },
    enabled: { default: true } // Propiedad para activar/desactivar desde HTML
  },
  init: function () {
    this.isDragging = false;
    this.previousPosition = { x: 0, y: 0 };
    
    this.onPointerDown = this.onPointerDown.bind(this);
    this.onPointerUp = this.onPointerUp.bind(this);
    this.onPointerMove = this.onPointerMove.bind(this);
    
    // Es más seguro escuchar en el window o document en WebAR, o esperar al canvas
    window.addEventListener('mousedown', this.onPointerDown);
    window.addEventListener('mouseup', this.onPointerUp);
    window.addEventListener('mousemove', this.onPointerMove);
    window.addEventListener('touchstart', this.onPointerDown, {passive: true});
    window.addEventListener('touchend', this.onPointerUp);
    window.addEventListener('touchmove', this.onPointerMove, {passive: true});
  },
  onPointerDown: function (e) {
    if (!this.data.enabled) return;
    this.isDragging = true;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    this.previousPosition = { x: clientX, y: clientY };
  },
  onPointerUp: function () {
    this.isDragging = false;
  },
  onPointerMove: function (e) {
    if (!this.data.enabled || !this.isDragging) return;
    
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    
    const deltaX = clientX - this.previousPosition.x;
    const deltaY = clientY - this.previousPosition.y;
    
    const rotation = this.el.getAttribute('rotation');
    
    this.el.setAttribute('rotation', {
      x: rotation.x - deltaY * this.data.speed,
      y: rotation.y + deltaX * this.data.speed,
      z: rotation.z
    });
    
    this.previousPosition = { x: clientX, y: clientY };
  }
});

// Componente para forzar a un objeto a estar anclado a la cámara (HUD)
// mientras sigue siendo hijo del target en el DOM (así MindAR controla su visibilidad)
AFRAME.registerComponent('fixed-to-camera', {
  init: function() {
    this.cameraEl = document.querySelector('#ar-camera');
    // Evitamos que herede transformaciones del MindAR Target
    this.el.object3D.matrixAutoUpdate = false;
  },
  tick: function () {
    if (!this.cameraEl) return;
    
    // Calculamos una matriz que sea equivalente a estar "pegado" 1.5m al frente de la cámara
    const camMatrix = this.cameraEl.object3D.matrixWorld;
    
    // Offset local en Z = -1.5
    const offset = new THREE.Matrix4().makeTranslation(0, 0, -1.5);
    
    // Multiplicamos la matriz de la cámara por el offset para obtener la posición mundial HUD
    const finalMatrix = camMatrix.clone().multiply(offset);
    
    // Forzamos la matriz de este objeto a esa posición perfecta
    this.el.object3D.matrixWorld.copy(finalMatrix);
  }
});

document.addEventListener('DOMContentLoaded', () => {
  const sceneEl = document.querySelector('a-scene');
  const cameraEl = document.querySelector('#ar-camera');
  const targets = document.querySelectorAll('.ar-target');

  const btnFlashlight = document.getElementById('btn-flashlight');
  const btnPhoto = document.getElementById('btn-photo');
  const btnVideo = document.getElementById('btn-video');
  
  const menuToggle = document.getElementById('menu-toggle');
  const uiContainer = document.querySelector('.ui-container');

  if (menuToggle && uiContainer) {
    menuToggle.addEventListener('click', () => {
      uiContainer.classList.toggle('collapsed');
      menuToggle.textContent = uiContainer.classList.contains('collapsed') ? '⚙️ Menú' : '❌ Cerrar';
    });
  }

  let isFlashlightOn = false;
  let isRecording = false;
  let mediaRecorder = null;
  let recordedChunks = [];

  // Resetear rotación de fábrica al encontrar el marcador
  targets.forEach(targetEl => {
    targetEl.addEventListener('targetFound', () => {
      const model = targetEl.querySelector('a-gltf-model');
      if (model) {
        // Devuelve el modelo a su rotación original (0,0,0) especificada en index.html
        model.setAttribute('rotation', '0 0 0');
      }
    });
  });

  // --- TOOLS LOGIC ---

  btnFlashlight.addEventListener('click', async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const track = stream.getVideoTracks()[0];
      const capabilities = track.getCapabilities();
      if (!capabilities.torch) { alert("La linterna no es compatible con este dispositivo."); return; }
      
      isFlashlightOn = !isFlashlightOn;
      await track.applyConstraints({ advanced: [{ torch: isFlashlightOn }] });
      btnFlashlight.classList.toggle('active', isFlashlightOn);
    } catch (err) {
      console.error("Error al acceder a la linterna:", err);
    }
  });

  btnPhoto.addEventListener('click', () => {
    const aframeCanvas = sceneEl.components.screenshot.getCanvas('perspective');
    const video = document.querySelector('video'); 
    if(!video) { alert("Cámara no iniciada aún"); return; }

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    ctx.drawImage(aframeCanvas, 0, 0, canvas.width, canvas.height);
    
    const dataURI = canvas.toDataURL('image/jpeg');
    const link = document.createElement('a');
    link.download = `webar-foto-${Date.now()}.jpg`;
    link.href = dataURI;
    link.click();
  });

  btnVideo.addEventListener('click', async () => {
    if (isRecording) {
      isRecording = false; // El loop drawFrame se detendrá
      mediaRecorder.stop();
      btnVideo.classList.remove('active');
      btnVideo.querySelector('span').textContent = 'Video+Mic';
      return;
    }

    try {
      const aframeCanvas = document.querySelector('canvas.a-canvas');
      const videoEl = document.querySelector('video');
      
      if(!videoEl) { alert("Cámara no iniciada"); return; }

      // Crear un canvas oculto que combinará el video real y el 3D en tiempo real
      const mergeCanvas = document.createElement('canvas');
      mergeCanvas.width = videoEl.videoWidth;
      mergeCanvas.height = videoEl.videoHeight;
      const ctx = mergeCanvas.getContext('2d');

      isRecording = true;
      btnVideo.classList.add('active');
      btnVideo.querySelector('span').textContent = 'Grabando...';

      // Loop de renderizado para el video
      const drawFrame = () => {
        if (!isRecording) return;
        // Dibujar el video de la cámara web como fondo
        ctx.drawImage(videoEl, 0, 0, mergeCanvas.width, mergeCanvas.height);
        // Dibujar el modelo 3D encima
        ctx.drawImage(aframeCanvas, 0, 0, mergeCanvas.width, mergeCanvas.height);
        requestAnimationFrame(drawFrame);
      };
      drawFrame(); // Iniciar loop

      // Capturar streams
      const canvasStream = mergeCanvas.captureStream(30);
      let audioStream = new MediaStream();
      try {
        audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e) {
        console.warn("Microfono no disponible o denegado.");
      }

      const tracks = [...canvasStream.getVideoTracks(), ...audioStream.getAudioTracks()];
      const combinedStream = new MediaStream(tracks);

      mediaRecorder = new MediaRecorder(combinedStream, { mimeType: 'video/webm' });
      recordedChunks = [];
      
      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) recordedChunks.push(e.data);
      };
      
      mediaRecorder.onstop = () => {
        const blob = new Blob(recordedChunks, { type: 'video/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `webar-video-${Date.now()}.webm`;
        a.click();
      };
      
      mediaRecorder.start();

    } catch (err) {
      console.error("Error al grabar video:", err);
      alert("Error al iniciar grabación");
      isRecording = false;
      btnVideo.classList.remove('active');
      btnVideo.querySelector('span').textContent = 'Video+Mic';
    }
  });

});
