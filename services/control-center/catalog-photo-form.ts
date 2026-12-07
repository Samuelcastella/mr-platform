import { Buffer } from "node:buffer";

const maxPhotoBytes=4*1024*1024;
export async function catalogPhotoForm(req:Request){
  const contentType=req.headers.get("content-type")||"";
  const reader=req.body?.getReader();
  if(!reader)return null;
  const chunks:Uint8Array[]=[];
  let length=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>maxPhotoBytes+64*1024){await reader.cancel();return null;}
      chunks.push(value);
    }
    return await new Response(new Uint8Array(Buffer.concat(chunks,length)),{
      headers:{"content-type":contentType}
    }).formData();
  }catch{return null;}
}

export async function photoBase64(fd:FormData){
  const file=fd.get("photo");
  if(!(file instanceof File)||!file.size)return null;
  if(file.size>maxPhotoBytes)return false;
  return Buffer.from(await file.arrayBuffer()).toString("base64");
}

export const photoPicker=`
  <label>Foto desde tu teléfono<input type="file" name="photo" accept="image/*" data-catalog-photo></label>
  <p class="meta" data-photo-message aria-live="polite">Elige una foto o usa un enlace HTTPS. Máximo 4 MB después de optimizar.</p>
  <img data-photo-preview hidden alt="Vista previa de la foto" width="112" height="112" style="object-fit:contain;max-width:100%">
`;

export const photoScript=String.raw`"use strict";
for (const input of document.querySelectorAll("[data-catalog-photo]")) {
  const form=input.form;
  const msg=form.querySelector("[data-photo-message]");
  const preview=form.querySelector("[data-photo-preview]");
  let revision=0, pending=false;
  form.addEventListener("submit",event=>{
    if(pending){event.preventDefault();msg.textContent="Espera a que la foto esté lista.";}
  });
  input.addEventListener("change",async()=>{
    const current=++revision, source=input.files[0];
    input.setCustomValidity("");
    preview.hidden=true;
    preview.removeAttribute("src");
    pending=Boolean(source);
    if(!source){msg.textContent="Elige una foto o usa un enlace HTTPS.";return;}
    const url=URL.createObjectURL(source);
    msg.textContent="Preparando vista previa…";
    try {
      const image=new Image();
      image.src=url;
      await image.decode();
      if(current!==revision)return;
      const scale=Math.min(1,1600/Math.max(image.naturalWidth,image.naturalHeight));
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
      canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
      const ctx=canvas.getContext("2d");
      ctx.fillStyle="#fff";
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",0.86));
      if(current!==revision)return;
      if(!blob||blob.size>4*1024*1024)throw new Error("image");
      const transfer=new DataTransfer();
      transfer.items.add(new File([blob],"foto-catalogo.jpg",{type:"image/jpeg"}));
      input.files=transfer.files;
      preview.src=canvas.toDataURL("image/jpeg",0.72);
      preview.hidden=false;
      msg.textContent="Foto lista para guardar.";
    } catch {
      if(current!==revision)return;
      const canSend=/\.(jpe?g|png|webp)$/i.test(source.name)&&source.size<=4*1024*1024;
      msg.textContent=canSend?"Puedes guardar la foto original.":"Prueba con una foto JPG, PNG o WebP de hasta 4 MB.";
      if(!canSend)input.setCustomValidity(msg.textContent);
    } finally {
      URL.revokeObjectURL(url);
      if(current===revision)pending=false;
    }
  });
}`;
