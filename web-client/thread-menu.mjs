export function threadMenu(remove) {
  const menu = document.querySelector("#threadMenu");
  const confirm = document.querySelector("#deleteDialog");
  const cancel = confirm.querySelector("button");
  const submit = confirm.querySelector(".danger");
  const error = confirm.querySelector("[role=alert]");
  let target;
  let timer;
  let pressed = false;
  const stop = () => clearTimeout(timer);
  function close() {
    stop();
    menu.close();
    confirm.close();
    target = null;
  }
  function show(button, id, x, y) {
    stop();
    if (confirm.open || !button.isConnected) return;
    if (button.matches(":active") && matchMedia("(pointer:coarse)").matches) {
      const bounds = button.getBoundingClientRect();
      y = bounds.bottom + 4 < innerHeight - 68 ? bounds.bottom + 4 : bounds.top - 64;
    }
    target = { id, title:button.querySelector("b").textContent };
    pressed = false;
    menu.showModal();
    menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + "px";
  }
  menu.onpointerdown = () => { pressed = true; };
  menu.onclick = event => {
    if (event.detail && !pressed) return;
    if (!event.target.closest("button")) return menu.close();
    menu.close();
    confirm.querySelector("b").textContent = target.title;
    error.textContent = "";
    submit.disabled = cancel.disabled = false;
    confirm.showModal();
    cancel.focus();
  };
  cancel.onclick = close;
  confirm.oncancel = event => { if (submit.disabled) event.preventDefault(); };
  submit.onclick = async () => {
    const current = target;
    if (!current || submit.disabled) return;
    cancel.disabled = submit.disabled = true;
    try {
      await remove(current.id);
      if (target === current) close();
    } catch (e) {
      if (target !== current) return;
      error.textContent = e.message;
      cancel.disabled = false;
      cancel.focus();
    }
  };
  function bind(button, id) {
    button.setAttribute("aria-haspopup", "dialog");
    button.oncontextmenu = event => {
      event.preventDefault();
      const rect = button.getBoundingClientRect();
      show(button, id, event.clientX || rect.left + 30, event.clientY || rect.bottom);
    };
    button.onkeydown = event => {
      if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
        event.preventDefault();
        button.oncontextmenu(event);
      }
    };
    button.onpointerdown = event => {
      stop();
      if (event.pointerType === "mouse" || !event.isPrimary) return;
      const {clientX:x,clientY:y} = event;
      button.onpointermove = e => { if (Math.hypot(e.clientX-x,e.clientY-y)>9) stop(); };
      timer = setTimeout(() => show(button,id,x,y),550);
    };
    button.onpointerup = button.onpointercancel = button.onpointerleave = stop;
    button.addEventListener("click", e => {
      if (menu.open || confirm.open) e.stopImmediatePropagation();
    }, true);
  }
  return { bind, close, dismiss(id) { if (target?.id === id) close(); } };
}
