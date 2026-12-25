import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Upload } from 'lucide-react';
import { uploadProductPhoto } from './api';

const photoTypes = ['image/jpeg', 'image/png', 'image/webp'];

export function ProductEditor({ product, run, save, cancel }) {
  const picker = useRef(null);
  const [url, setUrl] = useState(product.imageUrl || '');
  const [hostedPreview, setHostedPreview] = useState(product.imageUrl || '');
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState('');
  const [problem, setProblem] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [broken, setBroken] = useState('');

  useEffect(() => {
    if (!file) return;
    const src = URL.createObjectURL(file);
    setPreview(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);

  function selectPhoto(event) {
    const selected = event.target.files[0];
    if (!selected) return;
    event.target.value = '';
    setUploadError('');
    if (!photoTypes.includes(selected.type) || !selected.size || selected.size > 5 * 1024 * 1024) {
      setProblem('Choose a JPG, PNG or WebP photo up to 5 MB.');
      return;
    }
    setProblem('');
    setFile(selected);
  }

  function submit(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    run(async () => {
      let imageUrl = url.trim() || null;
      if (file) {
        setUploadError('');
        setUploading(true);
        try {
          imageUrl = await uploadProductPhoto(file);
          // Keep a successful upload if the subsequent product or stock write needs a retry.
          setUrl(imageUrl);
          setHostedPreview(imageUrl);
          setFile(null);
        } catch (error) {
          if (error.status === 401) throw error;
          setUploadError(error.message);
          return;
        } finally {
          setUploading(false);
        }
      }
      await save({ ...fields, imageUrl });
    });
  }

  const src = file ? preview : hostedPreview === url ? hostedPreview : '';
  return (
    <form onSubmit={submit}>
      <label>
        Product name
        <input required maxLength="200" name="title" defaultValue={product.title} />
      </label>
      <label>
        Price (INR)
        <input required type="number" step=".01" min=".01" name="price" defaultValue={product.price} />
      </label>
      <label>
        Available stock
        <input
          required
          type="number"
          min="0"
          max="1000000"
          name="quantity"
          defaultValue={product.quantity ?? 0}
        />
      </label>
      <label>
        Description
        <textarea name="description" maxLength="2000" defaultValue={product.description} />
      </label>
      <section className="photo-editor" aria-label="Product photo">
        <div className="photo-preview">
          {src && broken !== src ? (
            <img
              alt="Product preview"
              src={src}
              referrerPolicy="no-referrer"
              onError={() => setBroken(src)}
            />
          ) : (
            <ImagePlus size={28} aria-hidden="true" />
          )}
        </div>
        <div>
          <b>Product photo</b>
          <small>{file?.name || 'JPG, PNG or WebP · Up to 5 MB'}</small>
          <input hidden type="file" ref={picker} accept={photoTypes.join(',')} onChange={selectPhoto} />
          <div className="photo-actions">
            <button type="button" onClick={() => picker.current.click()}>
              <Upload size={15} /> {src ? 'Replace photo' : 'Choose photo'}
            </button>
            {(file || url) && (
              <button
                type="button"
                onClick={() => {
                  setProblem('');
                  setUploadError('');
                  if (file) setFile(null);
                  else setUrl('');
                }}
              >
                {file ? 'Undo' : 'Remove'}
              </button>
            )}
          </div>
        </div>
      </section>
      {uploadError && (
        <p className="error" role="alert">
          {uploadError}
        </p>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}{' '}
          <button type="button" onClick={() => setProblem('')}>
            Dismiss
          </button>
        </p>
      )}
      {file ? (
        <small role="status">
          {uploading ? 'Uploading photo…' : 'Your photo will upload when you save.'}
        </small>
      ) : (
        <label>
          Image URL (HTTPS)
          <input
            type="url"
            name="imageUrl"
            pattern="https://.+"
            maxLength={2048}
            placeholder="Or paste a hosted image URL"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onBlur={(e) => setHostedPreview(e.target.validity.valid ? url : '')}
          />
        </label>
      )}
      <button className="primary" disabled={Boolean(problem) || uploading}>
        {uploading ? 'Uploading photo…' : 'Save product'}
      </button>
      <button type="button" onClick={cancel}>
        Back
      </button>
    </form>
  );
}
