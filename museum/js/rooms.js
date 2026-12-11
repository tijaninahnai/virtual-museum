{
  "start": "hall",
  "lighting": { "exposure": 1.3, "fill": 1.0 },
  "rooms": [
    {
      "id": "hall",
      "name": "Main Hall",
      "height": 6,
      "shape": [
        { "x": 0, "z": 0, "w": 24, "d": 24 }
      ],
      "theme": {
        "wall": "#f1ece2", "ceiling": "#fbf9f4", "floor": "#6b5137",
        "light": "#fff4e0", "ambient": 0.9, "roomLight": 40, "spot": 55, "objectSpot": 60, "dust": 90
      },
      "spawn": { "x": 0, "z": 6, "yaw": 0 },
      "doors": [
        { "x": 0, "z": -11, "to": "north-gallery", "label": "North Gallery", "spawn": { "x": 0, "z": 6, "yaw": 0 } }
      ],
      "art": [
        { "type": "image", "src": "art/painting1.jpg", "title": "Painting One", "x": -6, "y": 1.8, "z": -11.6, "ry": 0, "w": 3.2 },
        { "type": "image", "src": "art/painting2.jpg", "title": "Painting Two", "x": 6, "y": 1.8, "z": -11.6, "ry": 0, "w": 3.2 },
        { "type": "video", "src": "art/video1.mp4", "title": "Video Piece", "x": -11.6, "y": 1.8, "z": 0, "ry": 1.5708, "w": 4 },
        { "type": "image", "src": "art/painting3.jpg", "title": "Painting Three", "x": 11.6, "y": 1.8, "z": -3, "ry": -1.5708, "w": 3 }
      ],
      "objects": [
        { "model": "models/sculpture.glb", "preview": "art/sculpture.jpg", "title": "Sculpture", "x": 0, "z": -5, "height": 1.2 }
      ]
    },
    {
      "id": "north-gallery",
      "name": "North Gallery",
      "height": 5,
      "shape": [
        { "x": 0, "z": 0, "w": 20, "d": 20 }
      ],
      "theme": {
        "wall": "#2c3d4d", "ceiling": "#e6eef5", "floor": "#2a2a2a",
        "light": "#cfe6ff", "ambient": 0.8, "roomLight": 35, "spot": 50, "objectSpot": 55, "dust": 60
      },
      "spawn": { "x": 0, "z": 6, "yaw": 0 },
      "doors": [
        { "x": 0, "z": 9, "to": "hall", "label": "Main Hall", "spawn": { "x": 0, "z": -8, "yaw": 3.1416 } }
      ],
      "art": [
        { "type": "image", "src": "art/painting1.jpg", "title": "Painting One", "x": 0, "y": 1.8, "z": -9.6, "ry": 0, "w": 3 }
      ],
      "objects": []
    }
  ]
}
